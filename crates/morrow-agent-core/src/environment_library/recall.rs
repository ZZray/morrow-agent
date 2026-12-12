//! Read-only recall over a Host-selected knowledge root. No Session, tool grants,
//! model calls, index writes or copies of historical note bodies are involved.
pub use super::insights::{Conflict, Lesson, Support};
use super::{
    boundary, check_path, digest,
    insights::{Document, View},
    managed_revision, manifest, ranking, read, reusable_status, Entry, CONTENT_CAP, FILE_CAP,
};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{fs, io::ErrorKind, path::Path};

const MAX_PERSONAL: usize = 100;
// Keep personal notes visible to the agent within the Desk editor's read limit
// (32 KiB body plus space for the Markdown heading and line breaks).
const PERSONAL_BYTES: usize = CONTENT_CAP + 1024;
// A Host tool value is itself JSON text inside the next model request. Bound
// both escaping layers, leaving room for another lookup and the turn envelope.
const RESULT_BYTES: usize = 4096;

fn projected_bytes(value: &impl Serialize) -> Result<usize> {
    Ok(serde_json::to_vec(&serde_json::to_string(value)?)?.len())
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    UserNote,
    AgentKnowledge,
}

#[derive(Debug, Serialize)]
pub struct Hit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lesson: Option<Lesson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supporting_tasks: Option<usize>,
    pub source: Source,
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub sha256: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
pub struct SearchResult {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub conflicts: Vec<Conflict>,
    pub query: String,
    pub hits: Vec<Hit>,
    pub count: usize,
    /// True when sources were missed or the byte budget cut the requested top K short.
    pub partial: bool,
    pub unavailable: usize,
    pub untrusted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResult {
    pub source: Source,
    pub path: String,
    pub content: String,
    pub total_bytes: usize,
    pub truncated: bool,
    pub sha256: String,
    pub status: String,
    pub untrusted: bool,
}

/// Bound by the Host, never constructed from a model-supplied directory.
/// Personal files use the existing <16 lowercase hex digits>.md convention.
pub struct Bank<'a> {
    root: &'a Path,
    personal: Option<&'a str>,
    context: &'a str,
}

struct Selection {
    notes: Vec<Note>,
    view: View,
    partial: bool,
    unavailable: usize,
}

struct Note {
    title: String,
    page: ReadResult,
}

fn personal_file(name: &str) -> bool {
    name.strip_suffix(".md")
        .is_some_and(|id| id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

impl<'a> Bank<'a> {
    pub fn new(root: &'a Path, personal_dir: Option<&'a str>) -> Result<Self> {
        if let Some(dir) = personal_dir {
            ensure!(
                (1..=64).contains(&dir.len())
                    && !dir.eq_ignore_ascii_case("notes")
                    && dir.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
                "invalid personal note directory"
            );
        }
        Ok(Self { root, personal: personal_dir, context: "" })
    }

    /// Host-owned user text. A model shortening a query cannot widen this scope.
    pub fn with_context(mut self, context: Option<&'a str>) -> Result<Self> {
        let context = context.unwrap_or_default();
        ensure!(context.chars().count() <= 32000, "recall context exceeds limit");
        self.context = context;
        Ok(self)
    }

    fn index(&self) -> Result<String> {
        let path = self.root.join("INDEX.md");
        check_path(&path)?;
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(String::new()),
            Err(error) => Err(error.into()),
            Ok(_) => read(&path, FILE_CAP),
        }
    }

    // Allow-list both namespaces before opening any file. In particular, the caller
    // cannot fetch INDEX.md, an old revision, a dot path or another Markdown file.
    fn load(&self, path: &str, entries: &[Entry]) -> Result<Note> {
        let managed = if let Some(id) = managed_revision(path) {
            let entry = entries
                .iter()
                .find(|e| e.id == id && e.path == path && e.status != "revoked")
                .context("knowledge revision no longer available")?;
            Some(entry)
        } else {
            ensure!(
                path.split_once('/').is_some_and(|(dir, name)| Some(dir) == self.personal && personal_file(name)),
                "not an active memory path"
            );
            None
        };
        let content = read(&self.root.join(path), if managed.is_some() { FILE_CAP } else { PERSONAL_BYTES })?;
        let (source, title, sha256, status) = if let Some(entry) = managed {
            let status = reusable_status(path, &content, entries)?;
            (Source::AgentKnowledge, entry.title.clone(), entry.sha256.clone(), status)
        } else {
            let title = content.lines().next().unwrap_or_default().trim_start_matches('#').trim();
            (Source::UserNote, title.chars().take(120).collect(), digest(&content), "personal")
        };
        Ok(Note {
            title,
            page: ReadResult {
                source,
                path: path.to_owned(),
                total_bytes: content.len(),
                content,
                truncated: false,
                sha256,
                status: status.to_owned(),
                untrusted: true,
            },
        })
    }

    pub fn read(&self, path: &str) -> Result<ReadResult> {
        let index = self.index()?;
        let (entries, _) = manifest(&index)?;
        let Selection { notes, view, .. } = self.select(&entries, "")?;
        let mut page = match notes.into_iter().enumerate().find(|(_, n)| n.page.path == path) {
            Some((i, note)) if view.visible[i] => note.page,
            Some(_) => anyhow::bail!("memory is outside the current scope, superseded, expired or disputed"),
            None => {
                // Retain the integrity diagnostic without permitting a path outside the bounded scan.
                self.load(path, &entries)?;
                anyhow::bail!("memory not in current selection")
            }
        };
        let mut high = page.content.len().min(RESULT_BYTES);
        page.content.truncate(boundary(&page.content, high));
        if projected_bytes(&page)? > RESULT_BYTES {
            page.truncated = true;
            let text = std::mem::take(&mut page.content);
            let mut low = 0;
            while low < high {
                let mid = (low + high).div_ceil(2);
                page.content.clear();
                page.content.push_str(&text[..boundary(&text, mid)]);
                if projected_bytes(&page)? <= RESULT_BYTES {
                    low = mid;
                } else {
                    high = mid - 1;
                }
            }
            page.content.clear();
            page.content.push_str(&text[..boundary(&text, low)]);
        }
        page.truncated = page.content.len() < page.total_bytes;
        ensure!(self.index()? == index, "knowledge index changed during read");
        Ok(page)
    }

    fn select(&self, entries: &[Entry], query: &str) -> Result<Selection> {
        let mut paths: Vec<_> = entries.iter().filter(|e| e.status != "revoked").map(|e| e.path.clone()).collect();
        let mut partial = false;
        if let Some(dir) = self.personal {
            let directory = self.root.join(dir);
            check_path(&directory)?;
            match fs::read_dir(directory) {
                Ok(files) => {
                    let mut count = 0;
                    for (i, file) in files.enumerate() {
                        if i >= MAX_PERSONAL * 2 {
                            partial = true;
                            break;
                        }
                        let name = file?.file_name();
                        let Some(name) = name.to_str().filter(|name| personal_file(name)) else { continue };
                        if count == MAX_PERSONAL {
                            partial = true;
                            break;
                        }
                        count += 1;
                        paths.push(format!("{dir}/{name}"));
                    }
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        // The manifest and personal collection are both bounded. Sort before
        // ranking to break ties deterministically across directory enumerations.
        paths.sort();
        let mut notes = Vec::with_capacity(paths.len());
        let mut unavailable = 0;
        for path in paths {
            match self.load(&path, entries) {
                Ok(note) => notes.push(note),
                Err(_) => unavailable += 1,
            }
        }
        let docs: Vec<_> = notes
            .iter()
            .map(|note| Document {
                title: &note.title,
                path: &note.page.path,
                sha256: &note.page.sha256,
                status: &note.page.status,
                body: &note.page.content,
            })
            .collect();
        let view = View::derive(&docs, self.context, query, !partial && unavailable == 0);
        unavailable += view.unavailable;
        Ok(Selection { notes, view, partial, unavailable })
    }

    pub fn search(&self, query: &str, limit: usize) -> Result<SearchResult> {
        let query = query.trim();
        ensure!(!query.is_empty() && query.chars().count() <= 200, "query must be 1 to 200 characters");
        ensure!((1..=20).contains(&limit), "limit must be 1 to 20");
        let index = self.index()?;
        let (entries, _) = manifest(&index)?;
        let Selection { notes, mut view, partial, unavailable } = self.select(&entries, query)?;
        let selected: Vec<_> = (0..notes.len()).filter(|&i| view.visible[i]).collect();
        let input: Vec<_> =
            selected.iter().map(|&i| (notes[i].title.as_str(), notes[i].page.content.as_str())).collect();
        let ranked = if view.chain.is_empty() {
            let mut ranked = Vec::new();
            let mut included = vec![false; selected.len()];
            for (pos, snippet) in super::semantic::rank(&view, self.context, &input)? {
                if let Some((index, offset)) = view.counterexamples[selected[pos]] {
                    if let Ok(other) = selected.binary_search(&index) {
                        if !included[other] {
                            ranked.push((other, ranking::excerpt(input[other].1, offset)));
                            included[other] = true;
                        }
                    }
                }
                if !included[pos] {
                    ranked.push((pos, snippet));
                    included[pos] = true;
                }
            }
            ranked
        } else {
            view.chain
                .iter()
                .filter_map(|(index, offset)| {
                    let pos = selected.iter().position(|i| i == index)?;
                    Some((pos, ranking::excerpt(input[pos].1, *offset)))
                })
                .collect()
        };
        let mut result = SearchResult {
            conflicts: Vec::new(),
            query: query.to_owned(),
            count: 0,
            hits: Vec::new(),
            partial: partial || unavailable > 0,
            unavailable,
            untrusted: true,
        };
        for conflict in view.conflicts {
            if result.conflicts.len() >= 3 {
                result.partial = true;
                break;
            }
            result.conflicts.push(conflict);
            if projected_bytes(&result)? > RESULT_BYTES {
                result.conflicts.pop();
                result.partial = true;
                break;
            }
        }
        let mut cited = std::collections::BTreeSet::new();
        for (pos, snippet) in ranked {
            let i = selected[pos];
            let note = &notes[i];
            if cited.contains(&note.page.path) {
                continue;
            }
            if result.count == limit {
                break;
            }
            let lesson = view.lessons[i].take();
            result.hits.push(Hit {
                lesson,
                supporting_tasks: view.supporting_tasks[i],
                source: note.page.source,
                title: note.title.clone(),
                path: note.page.path.clone(),
                snippet,
                sha256: note.page.sha256.clone(),
                status: note.page.status.clone(),
            });
            result.count = result.hits.len();
            if projected_bytes(&result)? > RESULT_BYTES && result.hits.last().unwrap().lesson.is_some() {
                result.hits.last_mut().unwrap().lesson = None;
                result.partial = true;
            }
            if projected_bytes(&result)? > RESULT_BYTES {
                result.hits.pop();
                result.count = result.hits.len();
                result.partial = true;
                break;
            }
            if let Some(lesson) = &result.hits.last().unwrap().lesson {
                cited.extend(lesson.sources.iter().map(|source| source.path.clone()));
            }
        }
        if !view.chain.is_empty() && result.count < view.chain.len() {
            result.partial = true;
            result.hits.clear();
            result.count = 0;
        }
        ensure!(self.index()? == index, "knowledge index changed during search");
        Ok(result)
    }
}
