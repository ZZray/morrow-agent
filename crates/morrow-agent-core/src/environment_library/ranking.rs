//! Rank only the caller's current, visible notes. No retained index or cross-query state.
use std::collections::BTreeMap;

fn han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{20000}'..='\u{323af}')
}

// Borrow terms from one pass over the text. Keep separators inside identifiers
// (ERR_IO, E-42, 1.2.3), but don't join across punctuation or whitespace.
pub(super) fn terms<'a>(text: &'a str, mut visit: impl FnMut(&'a str, usize)) {
    let mut word = None;
    let mut previous = None;
    for (at, c) in text.char_indices().chain(std::iter::once((text.len(), '\0'))) {
        if c.is_ascii_alphanumeric()
            || (word.is_some()
                && matches!(c, '_' | '-' | '.')
                && text.as_bytes().get(at + 1).is_some_and(u8::is_ascii_alphanumeric))
        {
            word.get_or_insert(at);
        } else if let Some(start) = word.take() {
            visit(&text[start..at], start);
        }
        if han(c) {
            if let Some(start) = previous {
                visit(&text[start..at + c.len_utf8()], start);
            }
            previous = Some(at);
        } else {
            previous = None;
        }
    }
}

pub(super) fn excerpt(body: &str, at: usize) -> String {
    // Reserve room for both ellipses. ASCII folding preserves original byte offsets.
    const WINDOW: usize = 480 - 2 * '…'.len_utf8();
    let mut start = at.saturating_sub(120).min(body.len().saturating_sub(WINDOW));
    while !body.is_char_boundary(start) {
        start += 1;
    }
    let mut end = (start + WINDOW).min(body.len());
    while !body.is_char_boundary(end) {
        end -= 1;
    }
    let text = body[start..end].split_whitespace().collect::<Vec<_>>().join(" ");
    format!("{}{}{}", if start > 0 { "…" } else { "" }, text, if end < body.len() { "…" } else { "" })
}

pub(super) fn rank(query: &str, notes: &[(&str, &str)]) -> Vec<(usize, String)> {
    let query = query.trim().to_ascii_lowercase();
    if query.is_empty() || notes.is_empty() {
        return Vec::new();
    }
    const STOP: &[&str] = &[
        "a", "an", "the", "and", "or", "of", "to", "in", "for", "on", "is", "are", "what", "how", "do", "i", "can",
        "please", "什么", "怎么", "如何", "一下", "请问", "是否", "可以", "这个", "那个", "我们", "我的", "你的", "的",
        "了", "吗",
    ];
    let mut index = BTreeMap::new();
    let mut saw_term = false;
    terms(&query, |term, _| {
        saw_term = true;
        if !STOP.contains(&term) {
            let id = index.len();
            index.entry(term).or_insert(id);
        }
    });
    // A single Han character has no bigrams; preserve its literal search.
    if index.is_empty() && (saw_term || STOP.contains(&query.as_str()) || !query.chars().any(char::is_alphanumeric)) {
        return Vec::new();
    }

    // Keep only the first body position and title flag per query term, so repetition
    // in a long log doesn't drown out a short, relevant note.
    let mut frequency = vec![0; index.len()];
    let mut matches = Vec::with_capacity(notes.len());
    let code = |term: &str| term.bytes().any(|b| b.is_ascii_digit() || b == b'_');
    let code_id = index.get(query.as_str()).copied().filter(|_| code(&query));
    let required: Vec<_> = index.iter().filter_map(|(&term, &id)| code(term).then_some(id)).collect();
    for &(title, body) in notes {
        let title = title.to_ascii_lowercase();
        let body = body.to_ascii_lowercase();
        let mut found = vec![(false, None); index.len()];
        terms(&title, |term, _| {
            if let Some(&id) = index.get(term) {
                found[id].0 = true;
            }
        });
        terms(&body, |term, at| {
            if let Some(&id) = index.get(term) {
                found[id].1.get_or_insert(at);
            }
        });
        for (count, &(in_title, at)) in frequency.iter_mut().zip(&found) {
            if in_title || at.is_some() {
                *count += 1;
            }
        }
        // A prefix like E42 in E420 must not supply the title boost or anchor
        // the excerpt when a genuine E42 occurs later in the note.
        let (in_title, literal) = match code_id {
            Some(id) => found[id],
            None => (title.contains(&query), body.find(&query)),
        };
        matches.push((in_title, literal, found));
    }

    let han_count = index.keys().filter(|term| !term.is_ascii()).count();
    let mut lists = [Vec::new(), Vec::new(), Vec::new()];
    let mut excerpts: Vec<(usize, usize, f64)> = Vec::new();
    for (i, (in_title, literal, found)) in matches.into_iter().enumerate() {
        let mut words = 0.0;
        let mut matched_han = 0;
        let mut identifiers = 0.0;
        // Every distinct identifier must occur whole in this note. A matching
        // device number cannot compensate for a different error code.
        if required.iter().any(|&id| found[id] == (false, None)) {
            continue;
        }
        let mut best = (0.0, 0);
        for (&term, &id) in &index {
            let (title, offset) = found[id];
            if !title && offset.is_none() {
                continue;
            }
            let weight = 1.0 + ((notes.len() + 1) as f64 / (frequency[id] + 1) as f64).ln();
            let score = if title { 2.0 * weight } else { weight };
            if term.is_ascii() {
                identifiers += score;
            } else {
                words += score;
                matched_han += 1;
            }
            if let Some(at) = offset {
                if weight > best.0 || (weight == best.0 && at < best.1) {
                    best = (weight, at);
                }
            }
        }
        // Don't answer a mixed question with just an unnumbered name match.
        if required.is_empty()
            && han_count > 0
            && (matched_han == 0 || han_count >= 4 && matched_han < 2 && identifiers == 0.0)
        {
            continue;
        }
        let exact = if in_title {
            2.0
        } else if literal.is_some() {
            1.0
        } else {
            0.0
        };
        if exact + words + identifiers == 0.0 {
            continue;
        }
        let pos = excerpts.len();
        excerpts.push((i, literal.unwrap_or(best.1), 0.0));
        for (list, score) in lists.iter_mut().zip([exact, words, identifiers]) {
            if score > 0.0 {
                list.push((pos, score));
            }
        }
    }
    // Reciprocal rank fusion, k=60. Stable sorts keep the caller's order on ties.
    for mut list in lists {
        list.sort_by(|a, b| b.1.total_cmp(&a.1));
        for (rank, (pos, _)) in list.into_iter().enumerate() {
            excerpts[pos].2 += 1.0 / (61 + rank) as f64;
        }
    }
    excerpts.sort_by(|a, b| b.2.total_cmp(&a.2));
    excerpts.into_iter().map(|(i, at, _)| (i, excerpt(notes[i].1, at))).collect()
}

#[cfg(test)]
mod tests {
    use super::rank;

    fn order(q: &str, notes: &[(&str, &str)]) -> Vec<usize> {
        rank(q, notes).into_iter().map(|(i, _)| i).collect()
    }

    #[test]
    fn mixed_query_requires_more_than_a_name_and_rewards_both_signals() {
        assert_eq!(order("更新失败怎么恢复", &[("", "今天更新完成"), ("", "更新失败，已经恢复。")]), [1]);
        let a = ("RyDev 升级记录", "更新失败，改用离线包恢复。");
        let b = ("Ray 维护", "更新失败后怎么恢复");
        let c = ("RyDev 网络", "首次配对成功");
        let q = "RyDev的更新失败后怎么恢复";
        assert_eq!(order(q, &[a, b, c]), [0, 1]);
        assert_eq!(order(q, &[b, c, a]), [2, 0]);
        assert_eq!(order(q, &[b, c]), [0]);
        assert_eq!(order("rydev", &[a, b, c]), [0, 2]);
        let mut notes = vec![c; 99];
        notes.push(a);
        assert_eq!(order(q, &notes), [99]);
    }

    #[test]
    fn exact_phrases_title_and_single_characters() {
        let notes = [("设备", "Disk full"), ("FULL", "disk"), ("Disk Full", "查看日志")];
        assert_eq!(order(" disk FULL ", &notes), [2, 0, 1]);
        assert_eq!(order("志", &notes), [2]);
        assert!(order("the and", &[("the", "the and")]).is_empty());
        assert!(order("怎么", &[("怎么", "")]).is_empty());
        assert!(order("请问 一下", &[("请问", "请问 一下")]).is_empty());
        assert!(order("打印机", &notes).is_empty());
    }

    #[test]
    fn identifier_boundaries_and_case() {
        let notes = [("错误码", "E-420 ERR_CANCELLED"), ("", "e-42 ERR_cancel.")];
        assert_eq!(order("错误码 E-42", &notes), [1]);
        assert_eq!(order("ERR_CANCEL", &notes), [1]);
        assert!(order("e-4", &notes).is_empty());
        let log = format!("E420 {} E42: timeout", "日志".repeat(300));
        let hits = rank("e42", &[("E420", &log), ("E42", "recovered")]);
        assert_eq!(hits[0].0, 1);
        assert!(hits[1].1.contains("E42: timeout"));
    }

    #[test]
    fn every_distinct_code_must_match_the_same_note() {
        let notes = [
            ("RyDev2", "错误 E420"),
            ("RyDev20", "错误 E42"),
            ("RyDev2", "错误 e42"),
            ("RYDEV2", "错误 E42, 工单 CASE-1034"),
            ("RyDev2", "错误 E42, 工单 CASE-10340"),
        ];
        assert!(order("RyDev2 错误 E42", &notes[..2]).is_empty());
        assert_eq!(order("RyDev2 错误 E42", &notes), [2, 3, 4]);
        assert_eq!(order("RyDev2 CASE-1034 e42 E42", &notes), [3]);
    }

    #[test]
    fn rare_terms_beat_repetition_and_excerpts_preserve_the_original() {
        let text = format!("{}离线包恢复\n{}", "💡日志".repeat(450), "错误".repeat(240));
        let notes = [("", "错误错误错误"), ("", &text), ("", "错误")];
        let hits = rank("错误时如何使用离线包", &notes);
        assert_eq!(hits[0].0, 1);
        let snippet = &hits[0].1;
        assert!(snippet.len() <= 480 && snippet.starts_with('…') && snippet.ends_with('…'));
        assert!(snippet.contains("离线包恢复"));
    }
}
