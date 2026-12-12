//! CPU inference for sentence-transformers/static-similarity-mrl-multilingual-v1
//! revision b68f4122911bcffcd6e1f695f2d99cd6788972d8. Verify the whole weights
//! digest when provisioning. Inference reads only the header and requested MRL prefixes.
use anyhow::{ensure, Result};
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{Arc, OnceLock},
};

const TOKENIZER_SHA256: &str = "11aaf894a4ccf3d95e8830e27c0f8152791fbbff2b988e29a265580b86edd216";
// The pinned safetensors file has exactly one array. Match its full header, including padding.
const HEADER: &[u8; 88] =
    br#"{"embedding.weight":{"dtype":"F32","shape":[105879,1024],"data_offsets":[0,433680384]}} "#;
const DATA_START: u64 = 8 + HEADER.len() as u64;
const ROWS: u32 = 105_879;
const STRIDE: u64 = 1024 * 4;
const FILE_BYTES: u64 = DATA_START + ROWS as u64 * STRIDE;
const DIMS: usize = 256;
const CACHE_ROWS: usize = 1024;
const MAX_TOKENS: usize = 128;
const MAX_WORD: usize = 100;
type Vocab = HashMap<String, u32>;
type Row = [f32; DIMS];

pub(super) struct Encoder {
    weights: File,
    vocab: Arc<Vocab>,
    cache: HashMap<u32, Row>,
}

fn vocabulary(json: &str) -> Result<Arc<Vocab>> {
    // Check each supplied file even if another directory already loaded this exact vocabulary.
    ensure!(super::digest(json) == TOKENIZER_SHA256, "unexpected embedding tokenizer");
    static VOCAB: OnceLock<Arc<Vocab>> = OnceLock::new();
    if let Some(vocab) = VOCAB.get() {
        return Ok(vocab.clone());
    }
    #[derive(Deserialize)]
    struct Tokenizer {
        model: WordPiece,
    }
    #[derive(Deserialize)]
    struct WordPiece {
        vocab: Vocab,
    }
    let vocab = serde_json::from_str::<Tokenizer>(json)?.model.vocab;
    ensure!(vocab.len() == ROWS as usize && vocab.values().all(|&id| id < ROWS), "invalid embedding vocabulary");
    Ok(VOCAB.get_or_init(|| Arc::new(vocab)).clone())
}

fn check_header(mut input: impl Read, size: u64) -> Result<()> {
    ensure!(size == FILE_BYTES, "unexpected embedding file size");
    let mut len = [0; 8];
    input.read_exact(&mut len)?;
    ensure!(u64::from_le_bytes(len) == HEADER.len() as u64, "unexpected embedding header length");
    let mut header = [0; HEADER.len()];
    input.read_exact(&mut header)?;
    ensure!(&header == HEADER, "unexpected embedding tensor layout");
    Ok(())
}

fn read_row(input: &mut (impl Read + Seek), id: u32) -> Result<Row> {
    ensure!(id < ROWS, "embedding row out of range");
    let offset = DATA_START + u64::from(id) * STRIDE;
    ensure!(offset + (DIMS * 4) as u64 <= FILE_BYTES, "embedding row exceeds file");
    input.seek(SeekFrom::Start(offset))?;
    let mut bytes = [0; DIMS * 4];
    input.read_exact(&mut bytes)?;
    let mut row = [0.; DIMS];
    for (value, chunk) in row.iter_mut().zip(bytes.as_chunks::<4>().0) {
        *value = f32::from_le_bytes(*chunk);
        ensure!(value.is_finite(), "non-finite embedding weight");
    }
    Ok(row)
}

impl Encoder {
    pub(super) fn open(dir: &Path) -> Result<Self> {
        let mut weights = super::open_file(&dir.join("model.safetensors"), false, false)?;
        let size = weights.metadata()?.len();
        check_header(&mut weights, size)?;
        let vocab = vocabulary(&super::read(&dir.join("tokenizer.json"), 2_563_370)?)?;
        Ok(Self { weights, vocab, cache: HashMap::new() })
    }

    pub(super) fn encode(&mut self, text: &str) -> Result<Option<Vec<f32>>> {
        let ids = tokenize(&self.vocab, text);
        if ids.is_empty() {
            return Ok(None);
        }
        let mut sum = [0_f64; DIMS];
        for id in &ids {
            if !self.cache.contains_key(id) && self.cache.len() == CACHE_ROWS {
                self.cache.clear();
            }
            let row = match self.cache.entry(*id) {
                std::collections::hash_map::Entry::Occupied(hit) => hit.into_mut(),
                std::collections::hash_map::Entry::Vacant(slot) => slot.insert(read_row(&mut self.weights, *id)?),
            };
            for (total, &weight) in sum.iter_mut().zip(row.iter()) {
                *total += f64::from(weight);
            }
        }
        Ok(normalize(sum, ids.len()))
    }
}

fn normalize(mut sum: [f64; DIMS], count: usize) -> Option<Vec<f32>> {
    for value in &mut sum {
        *value /= count as f64;
    }
    let norm = sum.iter().map(|x| x * x).sum::<f64>().sqrt();
    (norm > 0. && norm.is_finite()).then(|| sum.iter().map(|x| (x / norm) as f32).collect())
}

// Approximate BertNormalizer + BertPreTokenizer for Chinese and English. Never inject CLS/SEP.
fn standalone(c: char) -> bool {
    c.is_ascii_punctuation()
        || matches!(c as u32,
        0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x2a6df |
        0x2a700..=0x2ebef | 0x2f800..=0x2fa1f | 0x30000..=0x323af |
        0x2010..=0x2027 | 0x2030..=0x205e | 0x3001..=0x3030 |
        0xff01..=0xff0f | 0xff1a..=0xff20 | 0xff3b..=0xff40 | 0xff5b..=0xff65)
}

fn tokenize(vocab: &Vocab, text: &str) -> Vec<u32> {
    let mut ids = Vec::with_capacity(MAX_TOKENS);
    let mut word = String::new();
    let mut length = 0;
    // Also cap scans of unsegmentable input, for which no tokens would be emitted.
    for (index, c) in text.chars().flat_map(char::to_lowercase).chain([' ']).enumerate() {
        if ids.len() == MAX_TOKENS || index >= 16_384 {
            break;
        }
        if c.is_whitespace() || standalone(c) {
            if (1..=MAX_WORD).contains(&length) {
                pieces(vocab, &word, &mut ids);
            }
            word.clear();
            length = 0;
            if !c.is_whitespace() && ids.len() < MAX_TOKENS {
                let mut buf = [0; 4];
                let key: &str = c.encode_utf8(&mut buf);
                if let Some(&id) = vocab.get(key) {
                    ids.push(id);
                }
            }
        } else if !c.is_control()
            && !matches!(c, '\u{fffd}' | '\u{feff}' | '\u{0300}'..='\u{036f}' | '\u{200b}'..='\u{200f}')
        {
            length += 1;
            if length <= MAX_WORD {
                word.push(c);
            }
        }
    }
    ids
}

fn pieces(vocab: &Vocab, word: &str, ids: &mut Vec<u32>) {
    let start = ids.len();
    let mut rest = word;
    let mut candidate = String::with_capacity(word.len() + 2);
    while !rest.is_empty() {
        candidate.clear();
        if rest.len() != word.len() {
            candidate.push_str("##");
        }
        let prefix = candidate.len();
        candidate.push_str(rest);
        loop {
            if let Some(&id) = vocab.get(&candidate) {
                if ids.len() < MAX_TOKENS {
                    ids.push(id);
                }
                rest = &rest[candidate.len() - prefix..];
                break;
            }
            candidate.pop();
            if candidate.len() == prefix {
                ids.truncate(start); // WordPiece treats the whole word as unknown.
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn wordpiece_handles_chinese_case_punctuation_and_unknown_words() {
        let vocab: Vocab = ["中", "文", "，", "ry", "##dev", "r", "!", "a", "##a"]
            .into_iter()
            .enumerate()
            .map(|(id, word)| (word.to_string(), id as u32))
            .collect();
        assert_eq!(tokenize(&vocab, "中文，RyDev! rydevX"), [0, 1, 2, 3, 4, 6]);
        assert!(tokenize(&vocab, "ryX ☃").is_empty());
        assert_eq!(tokenize(&vocab, &"中".repeat(150)), vec![0; 128]);
        assert_eq!(tokenize(&vocab, &format!("{}RYDEV", "中".repeat(127)))[127], 3);
        assert_eq!(tokenize(&vocab, &"a".repeat(100)).len(), 100);
        assert!(tokenize(&vocab, &"a".repeat(101)).is_empty());
    }

    #[test]
    fn pinned_layout_rejects_wrong_tokenizer_length_shape_and_truncation() {
        assert!(vocabulary(r#"{"model":{"vocab":{"a":0}}}"#).is_err());
        let mut data = 88_u64.to_le_bytes().to_vec();
        data.extend_from_slice(HEADER);
        assert_eq!(FILE_BYTES, 433_680_480);
        check_header(&data[..], FILE_BYTES).unwrap();
        assert!(check_header(&data[..], FILE_BYTES - 1).is_err());
        assert!(check_header(&data[..90], FILE_BYTES).is_err());
        data[0] = 87;
        assert!(check_header(&data[..], FILE_BYTES).is_err());
        data[0] = 88;
        data[56] ^= 1;
        assert!(check_header(&data[..], FILE_BYTES).is_err());
    }

    #[test]
    fn row_reads_only_mrl_prefix_at_full_stride_and_checks_bounds() {
        let start = (DATA_START + STRIDE) as usize;
        let mut bytes = vec![0; start + 4 * DIMS];
        bytes[start..start + 4].copy_from_slice(&3_f32.to_le_bytes());
        bytes[start + 4..start + 8].copy_from_slice(&4_f32.to_le_bytes());
        let row = read_row(&mut Cursor::new(&bytes), 1).unwrap();
        let vector = normalize(row.map(f64::from), 2).unwrap();
        assert_eq!(vector.len(), 256);
        assert_eq!(&vector[..2], &[0.6, 0.8]);
        assert!(normalize([0.; DIMS], 1).is_none());
        assert!(read_row(&mut Cursor::new(&bytes), ROWS).is_err());
        assert!(read_row(&mut Cursor::new(&bytes[..bytes.len() - 1]), 1).is_err());
        for bad in [f32::NAN, f32::INFINITY] {
            bytes[start..start + 4].copy_from_slice(&bad.to_le_bytes());
            assert!(read_row(&mut Cursor::new(&bytes), 1).is_err());
        }
    }
}
