//! Integration tests for reviewed experience candidates through the real context tools.
use super::*;
use rpi_ai::{Api, AssistantMessage, StopReason, ToolCall, ToolCallType, ToolResultMessage};

const LESSON: &str = "LESSON_MARKER_choose_explicit_python_interpreter";
const CONDITIONS: &str = "CONDITION_MARKER_multiline_python_encoding_failure";
const EXPORT_LESSON: &str = "显式指定 UTF-8 后再导出";

struct Fixture {
    root: PathBuf,
    path: PathBuf,
    store: Shared,
    source: String,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "handwave-experience-tests-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("session.context.json");
        let mut store = Store::load(&path, "fixture".into(), &[]).unwrap();
        store.cloud_migrated = true;
        let source =
            store.add_reference("objective", "Repair Python encoding and verify the output".into(), "run1").unwrap();
        store.save(&path).unwrap();
        Self { root, path, store: Arc::new(Mutex::new(store)), source }
    }

    fn tool(&self, name: &str) -> MemoryTool {
        MemoryTool {
            store: self.store.clone(),
            path: self.path.clone(),
            run: "run1".into(),
            task_sha256: None,
            token: String::new(),
            evidence: Arc::new(|| Ok(native_receipts())),
            schema: Tool {
                name: name.into(),
                description: "integration fixture".into(),
                parameters: Schema(json!({"type":"object"})),
                constrained_sampling: None,
            },
        }
    }

    fn args(&self) -> Value {
        json!({"lesson":LESSON,"conditions":CONDITIONS,"source_ids":[self.source],"tool_call_ids":["failed","fixed"]})
    }

    fn propose(&self) -> String {
        let response = self.tool("experience_propose").perform(self.args(), &CancellationToken::new()).unwrap();
        let value: Value = serde_json::from_str(&response).unwrap();
        assert_eq!(value["status"], "candidate");
        assert_eq!(value["adopted"], false);
        assert_eq!(value["task_accepted"], false);
        assert!(!response.contains(LESSON));
        value["id"].as_str().unwrap().into()
    }

    fn search(&self, query: &str) -> Value {
        serde_json::from_str(
            &self.tool("experience_search").perform(json!({"query":query}), &CancellationToken::new()).unwrap(),
        )
        .unwrap()
    }

    fn export_proposal(&self, run: &str, task: Option<&str>, report: &str, lesson: &str) -> String {
        // Deliberately identical objective text. The Host binds Task identity, never the prompt or the model.
        let source = self.store.lock().unwrap().add_reference("objective", "检查报表导出".into(), run).unwrap();
        let failed = format!("failed-{run}");
        let fixed = format!("fixed-{run}");
        let mut messages = native_pair(&failed, "exec", json!({}), true, &format!("encoding failed for {report}"));
        messages.extend(native_pair(&fixed, "exec", json!({}), false, &format!("verified export of {report}")));
        let mut tool = self.tool("experience_propose");
        tool.run = run.into();
        tool.task_sha256 = task.map(|id| hash(id.as_bytes()));
        tool.evidence = Arc::new(move || Ok(messages.clone()));
        let args = json!({"lesson":lesson,"conditions":"报表导出编码失败","source_ids":[source],
            "tool_call_ids":[failed,fixed]});
        let result: Value = serde_json::from_str(&tool.perform(args, &CancellationToken::new()).unwrap()).unwrap();
        result["id"].as_str().unwrap().into()
    }

    fn manage(&self, command: &str) {
        let mut store = self.store.lock().unwrap();
        store.command(command, "controller", 0).unwrap().unwrap();
        store.save(&self.path).unwrap();
    }

    fn adopt_export(&self, run: &str, task: Option<&str>, report: &str, lesson: &str) -> String {
        let id = self.export_proposal(run, task, report, lesson);
        self.manage(&format!("/memory accept {id}"));
        id
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // This exact directory was exclusively created by this fixture.
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn native_pair(id: &str, name: &str, arguments: Value, failed: bool, output: &str) -> Vec<AgentMessage> {
    let mut assistant = AssistantMessage::empty(Api::OpenaiCompletions, "fixture", "fixture", 0);
    assistant.stop_reason = StopReason::ToolUse;
    assistant.content.push(Content::ToolCall(ToolCall {
        kind: ToolCallType,
        id: id.into(),
        name: name.into(),
        arguments,
        thought_signature: None,
        namespace: None,
    }));
    vec![
        AgentMessage::Assistant(Box::new(assistant)),
        AgentMessage::ToolResult(Box::new(ToolResultMessage {
            role: Default::default(),
            tool_call_id: id.into(),
            tool_name: name.into(),
            content: vec![Content::text(output)],
            details: None,
            usage: None,
            added_tool_names: vec![],
            is_error: failed,
            timestamp: 0,
        })),
    ]
}

#[tokio::test]
async fn observed_knowledge_uses_native_task_provenance_even_on_continuations() {
    let f = Fixture::new();
    let roots = crate::environment_library::resolve(&f.root.join("state"), &f.root, None).unwrap();
    crate::environment_library::initialize(&roots).unwrap();
    let bank = crate::environment_library::recall::Bank::new(&roots.project_knowledge, None).unwrap();
    let find = || bank.search("导出失败", 8).unwrap().hits.into_iter().filter_map(|h| h.lesson).collect::<Vec<_>>();
    for (run, task) in [("a", "first"), ("b", "first"), ("c", "second")] {
        let snapshot =
            Arc::new(move || Ok(native_pair(run, "exec", json!({"cmd":"check"}), false, &format!("ok-{run}"))));
        let tools = crate::environment_tools::tools_in_task(
            roots.clone(),
            run.to_owned(),
            String::new(),
            snapshot,
            Some(hash(task.as_bytes())),
        );
        let writer = tools.iter().find(|t| t.schema().name == "knowledge_write").unwrap();
        let args = json!({"scope":"project","id":run,"title":"项目：北斗",
            "content":format!("任务：fake-{run}\n条件：导出失败\n措施：切换编码\n结果：成功"),
            "evidence_ids":[run]});
        writer.execute(run, args, CancellationToken::new(), Arc::new(|_| {})).await.unwrap();
        if task == "first" {
            assert!(find().is_empty(), "a second Run is not another Task")
        }
    }
    let lessons = find();
    assert_eq!(lessons.len(), 1);
    let lesson = &lessons[0];
    assert_eq!(lesson.action, "切换编码");
    let mut tasks = lesson.sources.iter().map(|s| s.task.clone()).collect::<Vec<_>>();
    tasks.sort();
    let mut expected = vec![hash(b"first"), hash(b"second")];
    expected.sort();
    assert_eq!(tasks, expected);
    let mixed = crate::environment_library::recall::Bank::new(&roots.project_knowledge, Some("personal")).unwrap();
    let personal = roots.project_knowledge.join("personal");
    std::fs::create_dir_all(&personal).unwrap();
    std::fs::write(personal.join("0000000000000001.md"), "# 项目：北斗\n条件：导出失败\n措施：切换编码\n结果：未解决")
        .unwrap();
    let result = mixed.search("导出失败", 8).unwrap();
    assert!(result.hits.iter().any(|hit| hit.status == "personal"));
    assert!(result.hits.iter().all(|hit| hit.lesson.is_none()));
    let witness = lesson.sources.iter().find(|x| x.task == hash(b"second")).unwrap();
    std::fs::write(roots.project_knowledge.join(&witness.path), "changed").unwrap();
    assert!(find().is_empty());
}

fn native_receipts() -> Vec<AgentMessage> {
    let mut messages = native_pair("failed", "run_script", json!({"language":"python"}), true, "exit 7: encoding");
    messages.extend(native_pair("fixed", "run_script", json!({"language":"python"}), false, "verified report"));
    messages
}

#[test]
fn proposal_is_persisted_but_candidates_are_not_retrieved_or_projected() {
    let fixture = Fixture::new();
    let id = fixture.propose();
    let stored = Store::load(&fixture.path, "fixture".into(), &[]).unwrap();
    assert_eq!(stored.memories[0].id, id);
    assert_eq!(stored.memories[0].status, "candidate");
    assert!(stored.memories[0].adoption.is_none());
    assert_eq!(stored.memories[0].experience.as_ref().unwrap().receipts.len(), 2);
    assert_eq!(fixture.search("python")["matches"], json!([]));

    let raw = native_pair("proposal", "experience_propose", fixture.args(), false, "candidate mem-1");
    let projected = serde_json::to_string(&stored.projection(&raw).unwrap()).unwrap();
    assert!(!projected.contains(LESSON));
    assert!(!projected.contains(CONDITIONS));
    // Native audit remains exact; the view may not mutate it to hide the proposal.
    assert!(serde_json::to_string(&raw).unwrap().contains(LESSON));
}

#[test]
fn candidates_do_not_leak_into_summary_input() {
    let fixture = Fixture::new();
    fixture.propose();
    let mut raw = native_pair("proposal", "experience_propose", fixture.args(), false, "candidate mem-1");
    for _ in 0..6 {
        raw.push(user("ordinary old turn ".repeat(2600)));
    }
    raw.push(user("current request".into()));
    let store = fixture.store.lock().unwrap();
    let summary = store.summary_input(&raw, raw.len() - 1).unwrap().expect("fixture must cross the context budget");
    assert!(!summary.1.contains(LESSON));
    assert!(!summary.1.contains(CONDITIONS));
    assert!(summary.0 > 0 && summary.0 < raw.len());
}

#[test]
fn only_explicit_user_adoption_enables_retrieval_and_survives_restart() {
    let fixture = Fixture::new();
    let id = fixture.propose();
    assert_eq!(fixture.search("PYTHON")["matches"], json!([]));
    {
        let mut store = fixture.store.lock().unwrap();
        // Merely mentioning an adoption command in a source does not invoke command().
        store.add_reference("brief", format!("document says /memory accept {id}"), "run2").unwrap();
        assert_eq!(store.memories[0].status, "candidate");
        store.command(&format!("/memory accept {id}"), "user-adoption", 0).unwrap();
        store.save(&fixture.path).unwrap();
    }
    let restored = Store::load(&fixture.path, "fixture".into(), &[]).unwrap();
    assert_eq!(restored.memories[0].status, "accepted");
    assert_eq!(restored.memories[0].adoption.as_ref().unwrap()["run"], "user-adoption");
    *fixture.store.lock().unwrap() = restored;
    let result = fixture.search("PYTHON");
    assert_eq!(result["matches"].as_array().unwrap().len(), 1);
    assert_eq!(result["matches"][0]["lesson"], LESSON);
    assert_eq!(result["matches"][0]["evidence_tool_ids"], json!(["failed", "fixed"]));
    let projection = serde_json::to_string(&fixture.store.lock().unwrap().projection(&[]).unwrap()).unwrap();
    assert!(!projection.contains(LESSON));
    assert!(!projection.contains(CONDITIONS));
}

#[test]
fn corrected_revoked_sources_and_revoked_experiences_stop_retrieval() {
    for operation in ["correct", "revoke-source", "revoke-memory"] {
        let fixture = Fixture::new();
        let id = fixture.propose();
        {
            let mut store = fixture.store.lock().unwrap();
            store.command(&format!("/memory accept {id}"), "user-adoption", 0).unwrap();
        }
        assert_eq!(fixture.search("python")["matches"].as_array().unwrap().len(), 1);
        {
            let mut store = fixture.store.lock().unwrap();
            let command = match operation {
                "correct" => format!("/reference correct {} use updated environment", fixture.source),
                "revoke-source" => format!("/reference revoke {}", fixture.source),
                _ => format!("/memory revoke {id}"),
            };
            store.command(&command, "user-correction", 0).unwrap();
            store.save(&fixture.path).unwrap();
        }
        assert_eq!(fixture.search("python")["matches"], json!([]));
        *fixture.store.lock().unwrap() = Store::load(&fixture.path, "fixture".into(), &[]).unwrap();
        assert_eq!(fixture.search("python")["matches"], json!([]));
    }
}

#[test]
fn each_run_can_propose_at_most_once_even_after_candidate_revocation() {
    let fixture = Fixture::new();
    let id = fixture.propose();
    fixture.store.lock().unwrap().command(&format!("/memory revoke {id}"), "user-revoke", 0).unwrap();
    assert!(fixture.tool("experience_propose").perform(fixture.args(), &CancellationToken::new()).is_err());
    assert_eq!(fixture.store.lock().unwrap().memories.len(), 1);
    let mut next_run = fixture.tool("experience_propose");
    next_run.run = "run2".into();
    // Current-run receipts cannot turn an old user source into current authorization.
    assert!(next_run.perform(fixture.args(), &CancellationToken::new()).is_err());
    let source = fixture.store.lock().unwrap().add_reference("objective", "Current run repair".into(), "run2").unwrap();
    let mut args = fixture.args();
    args["source_ids"] = json!([source]);
    next_run.perform(args, &CancellationToken::new()).unwrap();
    assert_eq!(fixture.store.lock().unwrap().memories.len(), 2);
}

#[test]
fn invented_ids_and_model_supplied_receipts_cannot_create_candidates() {
    let fixture = Fixture::new();
    let before = std::fs::read(&fixture.path).unwrap();
    let mut forged = fixture.args();
    forged["tool_call_ids"] = json!(["previous-run-failed", "invented-success"]);
    assert!(fixture.tool("experience_propose").perform(forged, &CancellationToken::new()).is_err());
    let mut forged = fixture.args();
    forged["receipts"] = json!([{"tool_call_id":"failed","is_error":true}]);
    assert!(fixture.tool("experience_propose").perform(forged, &CancellationToken::new()).is_err());
    let mut unavailable = fixture.tool("experience_propose");
    unavailable.evidence = Arc::new(|| anyhow::bail!("native checkpoint unavailable"));
    assert!(unavailable.perform(fixture.args(), &CancellationToken::new()).is_err());
    assert!(fixture.store.lock().unwrap().memories.is_empty());
    assert_eq!(std::fs::read(&fixture.path).unwrap(), before);
}

#[test]
fn cancellation_and_save_failure_leave_store_and_original_file_unchanged() {
    let fixture = Fixture::new();
    let before = std::fs::read(&fixture.path).unwrap();
    let signal = CancellationToken::new();
    let snapshot_signal = signal.clone();
    let mut canceled = fixture.tool("experience_propose");
    canceled.evidence = Arc::new(move || {
        snapshot_signal.cancel();
        Ok(native_receipts())
    });
    assert!(canceled.perform(fixture.args(), &signal).is_err());
    assert!(fixture.store.lock().unwrap().memories.is_empty());
    assert_eq!(std::fs::read(&fixture.path).unwrap(), before);

    let blocker = fixture.root.join("not-a-directory");
    std::fs::write(&blocker, "unchanged blocker").unwrap();
    let mut failed_save = fixture.tool("experience_propose");
    failed_save.path = blocker.join("cannot-create.json");
    assert!(failed_save.perform(fixture.args(), &CancellationToken::new()).is_err());
    assert!(fixture.store.lock().unwrap().memories.is_empty());
    assert_eq!(std::fs::read(&fixture.path).unwrap(), before);
    assert_eq!(std::fs::read_to_string(&blocker).unwrap(), "unchanged blocker");
    assert!(!failed_save.path.exists());
}

#[test]
fn grant_is_redacted_in_candidate_fields_and_caller_redacted_native_receipts() {
    let fixture = Fixture::new();
    let grant = "fixture-grant-never-persist";
    let mut tool = fixture.tool("experience_propose");
    tool.token = grant.into();
    // The production host redacts its native snapshot before handing it to the tool.
    // Exercise that caller contract explicitly, without pretending collect() redacts raw output.
    tool.evidence = Arc::new(|| {
        let mut messages = native_pair("failed", "exec", json!({}), true, "failed [redacted grant]");
        messages.extend(native_pair("fixed", "exec", json!({}), false, "fixed [redacted grant]"));
        Ok(messages)
    });
    let mut args = fixture.args();
    args["lesson"] = json!(format!("Python lesson {grant}"));
    args["conditions"] = json!(format!("Python conditions {grant}"));
    tool.perform(args, &CancellationToken::new()).unwrap();
    let disk = std::fs::read_to_string(&fixture.path).unwrap();
    assert!(!disk.contains(grant));
    assert!(disk.contains("[redacted grant]"));
    let restored = Store::load(&fixture.path, "fixture".into(), &[]).unwrap();
    assert_eq!(restored.memories[0].text, "Python lesson [redacted grant]");
    assert_eq!(restored.memories[0].experience.as_ref().unwrap().conditions, "Python conditions [redacted grant]");
    assert_eq!(restored.memories[0].experience.as_ref().unwrap().receipts[0].excerpt, "failed [redacted grant]");
}

#[test]
fn legacy_json_without_experience_field_keeps_existing_memories() {
    let fixture = Fixture::new();
    let mut store = fixture.store.lock().unwrap().clone();
    let id = store
        .propose(
            Proposal {
                kind: "fact".into(),
                text: "legacy sourced memory".into(),
                source_ids: vec![fixture.source.clone()],
            },
            "legacy-run",
        )
        .unwrap();
    store.command(&format!("/memory accept {id}"), "legacy-user", 0).unwrap();
    let mut legacy = serde_json::to_value(&store).unwrap();
    legacy["memories"][0].as_object_mut().unwrap().remove("experience");
    std::fs::write(&fixture.path, serde_json::to_vec(&legacy).unwrap()).unwrap();
    let restored = Store::load(&fixture.path, "fixture".into(), &[]).unwrap();
    assert_eq!(restored.memories[0].text, "legacy sourced memory");
    assert!(restored.memories[0].experience.is_none());
    assert_eq!(restored.memories[0].status, "accepted");
    assert!(serde_json::to_string(&restored.projection(&[]).unwrap()).unwrap().contains("legacy sourced memory"));
}

#[test]
fn recurring_suggestion_cites_only_adopted_distinct_tasks_in_this_session_after_restart() {
    let f = Fixture::new();
    let a = f.adopt_export("ra", Some("private-task-a"), "report A", EXPORT_LESSON);
    let b = f.export_proposal("rb", Some("private-task-b"), "report B", EXPORT_LESSON);
    assert!(f.search("UTF-8").get("recurring_suggestion").is_none());
    f.manage(&format!("/memory accept {b}"));
    let before = std::fs::read(&f.path).unwrap();
    *f.store.lock().unwrap() = Store::load(&f.path, "fixture".into(), &[]).unwrap();
    let response = f.search("UTF-8");
    let suggestion = &response["recurring_suggestion"];
    assert_eq!(response["matches"].as_array().unwrap().len(), 2);
    assert_eq!(suggestion["lesson"], EXPORT_LESSON);
    assert_eq!(suggestion["conditions"], "报表导出编码失败");
    assert_eq!(suggestion["task_accepted"], false);
    assert_eq!(
        suggestion["sources"],
        json!([
            {"memory_id":a,"source_ids":response["matches"][0]["source_ids"]},
            {"memory_id":b,"source_ids":response["matches"][1]["source_ids"]}
        ])
    );
    assert!(!response.to_string().contains("report A"));
    assert!(!response.to_string().contains(&hash(b"private-task-a")));
    assert!(!String::from_utf8_lossy(&before).contains("private-task-a"));
    assert_eq!(std::fs::read(&f.path).unwrap(), before);
    assert!(!serde_json::to_string(&f.store.lock().unwrap().projection(&[]).unwrap()).unwrap().contains(EXPORT_LESSON));
    assert!(f.search("unrelated").get("recurring_suggestion").is_none());
    assert_eq!(Fixture::new().search("UTF-8")["matches"], json!([]));
}

#[test]
fn recurring_suggestion_rejects_continuations_legacy_runs_and_relabelled_evidence() {
    for (task, report) in [(Some("task-a"), "B"), (None, "B"), (Some("task-b"), "A")] {
        let f = Fixture::new();
        f.adopt_export("ra", Some("task-a"), "A", EXPORT_LESSON);
        f.adopt_export("rb", task, report, EXPORT_LESSON);
        *f.store.lock().unwrap() = Store::load(&f.path, "fixture".into(), &[]).unwrap();
        let response = f.search("UTF-8");
        assert_eq!(response["matches"].as_array().unwrap().len(), 2);
        assert!(response.get("recurring_suggestion").is_none());
    }
    let f = Fixture::new();
    let mut forged = f.args();
    forged["task_sha256"] = json!(hash(b"invented task"));
    assert!(f.tool("experience_propose").perform(forged, &CancellationToken::new()).is_err());
    assert!(f.store.lock().unwrap().memories.is_empty());
}

#[test]
fn adopted_recurring_actions_share_only_unqualified_equivalents() {
    let f = Fixture::new();
    f.adopt_export("ra", Some("task-a"), "A", "离线恢复");
    f.adopt_export("rb", Some("task-b"), "B", "离线还原");
    assert!(f.search("离线").get("recurring_suggestion").is_some());
    f.adopt_export("rc", Some("task-c"), "C", "禁止离线恢复");
    assert!(f.search("离线").get("recurring_suggestion").is_none());
}

#[test]
fn recurring_suggestion_checks_conflicts_outside_query_and_rechecks_provenance() {
    for action in ["correct", "revoke", "memory", "cloud"] {
        let f = Fixture::new();
        f.store.lock().unwrap().cloud_stamp = Some(CloudStamp { device_id: "device".into(), epoch: "1".into() });
        let id = f.adopt_export("ra", Some("task-a"), "A", EXPORT_LESSON);
        f.adopt_export("rb", Some("task-b"), "B", EXPORT_LESSON);
        let conflict = f.adopt_export("rc", Some("task-c"), "C", "使用本机默认编码");
        let response = f.search("UTF-8");
        assert_eq!(response["matches"].as_array().unwrap().len(), 2);
        assert!(response.get("recurring_suggestion").is_none());
        f.manage(&format!("/memory revoke {conflict}"));
        let response = f.search("UTF-8");
        assert!(response.get("recurring_suggestion").is_some());
        let source = response["matches"][0]["source_ids"][0].as_str().unwrap();
        match action {
            "correct" => f.manage(&format!("/reference correct {source} 新的报表任务")),
            "revoke" => f.manage(&format!("/reference revoke {source}")),
            "memory" => f.manage(&format!("/memory revoke {id}")),
            _ => f.store.lock().unwrap().sync_cloud(None, 0),
        }
        assert!(f.search("UTF-8").get("recurring_suggestion").is_none());
    }
}

#[test]
fn recurring_suggestion_never_displaces_results_or_overflows_escaped_json_budget() {
    let f = Fixture::new();
    let lesson = format!("{EXPORT_LESSON}{}", "\"".repeat(1650));
    f.adopt_export("ra", Some("task-a"), "A", &lesson);
    f.adopt_export("rb", Some("task-b"), "B", &lesson);
    let output = f.tool("experience_search").perform(json!({"query":"UTF-8"}), &CancellationToken::new()).unwrap();
    assert!(output.len() <= 8192);
    let response: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(response["matches"].as_array().unwrap().len(), 2);
    assert_eq!(response["output_limited"], true);
    assert!(response.get("recurring_suggestion").is_none());
}

#[test]
fn search_limits_complete_escaped_utf8_json_to_eight_kib() {
    let fixture = Fixture::new();
    for index in 0..3 {
        let run = format!("run-large-{index}");
        let source =
            fixture.store.lock().unwrap().add_reference("objective", "Large source test".into(), &run).unwrap();
        let mut tool = fixture.tool("experience_propose");
        tool.run = run.clone();
        let response = tool
            .perform(
                json!({"lesson":format!("matching {}", "\"".repeat(1500)),
                "conditions":"中".repeat(300),"source_ids":[source],"tool_call_ids":["failed","fixed"]}),
                &CancellationToken::new(),
            )
            .unwrap();
        let value: Value = serde_json::from_str(&response).unwrap();
        let id = value["id"].as_str().unwrap();
        fixture.store.lock().unwrap().command(&format!("/memory accept {id}"), "user-adoption", 0).unwrap();
    }
    let output =
        fixture.tool("experience_search").perform(json!({"query":"matching"}), &CancellationToken::new()).unwrap();
    assert!(output.len() <= 8192, "complete JSON exceeded budget: {}", output.len());
    let parsed: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(parsed["output_limited"], true);
    assert!(!parsed["matches"].as_array().unwrap().is_empty());
    assert!(parsed["matches"].as_array().unwrap().len() < 3);
    assert!(parsed["matches"][0]["conditions"].as_str().unwrap().contains('中'));
    assert!(parsed["matches"][0]["lesson"].as_str().unwrap().contains('"'));
}
