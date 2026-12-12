use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let mut random = [0u8; 8];
        getrandom::fill(&mut random).unwrap();
        let path = std::env::temp_dir().join(format!("handwave-knowledge-{:016x}", u64::from_le_bytes(random)));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn roots(&self) -> Roots {
        resolve(&self.0.join("state"), &self.0, None).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn tool(roots: Roots, name: &str) -> KnowledgeTool {
    KnowledgeTool {
        roots,
        run: "run-test".into(),
        grant: "grant-secret".into(),
        evidence: Arc::new(|ids| {
            Ok(
                json!({"source":"native_current_run","run":"run-test","receipts":ids.iter().map(|id|json!({"tool_call_id":id,"tool_name":"exec","is_error":false,"output_hash":"0".repeat(64)})).collect::<Vec<_>>()}),
            )
        }),
        schema: Tool {
            name: name.into(),
            description: String::new(),
            parameters: Schema(json!({})),
            constrained_sampling: None,
        },
    }
}
fn write_note(roots: &Roots, id: &str, expected: Option<&str>) -> Value {
    let mut args = json!({"scope":"project","id":id,"title":"Python environment","content":"Use the isolated Python interpreter. grant-secret"});
    if let Some(hash) = expected {
        args["expected_hash"] = json!(hash);
    }
    tool(roots.clone(), "knowledge_write").perform(args, &CancellationToken::new()).unwrap()
}

#[test]
fn recall_uses_current_versions_for_both_search_and_direct_reads() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let root = &roots.project_knowledge;
    let bank = recall::Bank::new(root, None).unwrap();
    let first = write_note(&roots, "build", None);
    let old_path = first["entry"]["path"].as_str().unwrap();
    assert_eq!(bank.read(old_path).unwrap().status, "draft");
    let updated = tool(roots.clone(), "knowledge_write")
        .perform(
            json!({"scope":"project","id":"build","title":"环境配置","content":"使用离线工具链",
            "expected_hash":first["entry"]["sha256"], "evidence_ids":["receipt"]}),
            &CancellationToken::new(),
        )
        .unwrap();
    let path = updated["entry"]["path"].as_str().unwrap();
    assert!(root.join(old_path).exists(), "the historical revision remains for audit");
    assert!(bank.read(old_path).is_err());
    assert_eq!(bank.search("interpreter", 8).unwrap().count, 0);
    let found = bank.search("离线工具链", 8).unwrap();
    assert_eq!(found.count, 1);
    assert_eq!(found.hits[0].status, "observed");
    assert_eq!(found.hits[0].sha256, bank.read(path).unwrap().sha256);
    tool(roots.clone(), "knowledge_revoke")
        .perform(
            json!({"scope":"project","id":"build","expected_hash":updated["entry"]["sha256"]}),
            &CancellationToken::new(),
        )
        .unwrap();
    assert!(bank.read(path).is_err());
    assert_eq!(bank.search("离线工具链", 8).unwrap().count, 0);
}

#[test]
fn recall_rejects_corrupt_versions_and_reports_incomplete_scans() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let root = &roots.project_knowledge;
    let bank = recall::Bank::new(root, None).unwrap();
    let note = write_note(&roots, "test", None);
    let path = note["entry"]["path"].as_str().unwrap();
    fs::write(root.join(path), "篡改的内容").unwrap();
    let result = bank.search("篡改", 8).unwrap();
    assert_eq!((result.count, result.partial, result.unavailable), (0, true, 1));
    assert!(bank.read(path).unwrap_err().to_string().contains("integrity_mismatch"));
    fs::write(root.join("INDEX.md"), BEGIN).unwrap();
    assert!(bank.search("篡改", 8).is_err());
    assert!(bank.read(path).is_err());
}

#[test]
fn recall_ranks_the_whole_personal_bank_and_refreshes_on_edit_or_removal() {
    let f = Fixture::new();
    let root = &f.0;
    let directory = root.join("personal");
    let bank = recall::Bank::new(root, Some("personal")).unwrap();
    assert_eq!(bank.search("离线包", 1).unwrap().count, 0);
    assert!(!directory.exists());
    fs::create_dir(&directory).unwrap();
    for i in 0..99 {
        fs::write(directory.join(format!("{i:016x}.md")), "# 维护记录\n\n更新失败后怎么恢复").unwrap();
    }
    let path = "personal/ffffffffffffffff.md";
    let text = "# RyDev 升级记录\n\n更新失败，改用离线包恢复。";
    fs::write(root.join(path), text).unwrap();
    let result = bank.search("RyDev的更新失败后怎么恢复", 1).unwrap();
    assert_eq!((result.count, result.partial), (1, false));
    assert_eq!(result.hits[0].path, path);
    assert_eq!(result.hits[0].sha256, digest(text));
    assert_eq!(bank.read(path).unwrap().content, text);
    assert!(recall::Bank::new(root, None).unwrap().read(path).is_err());
    let edited = format!("# 更新记录\n{}新版", "💡".repeat(5000));
    fs::write(root.join(path), &edited).unwrap();
    let page = bank.read(path).unwrap();
    assert!(page.truncated && page.content.len() <= 4096 && edited.starts_with(&page.content));
    assert_eq!(page.total_bytes, edited.len());
    assert_eq!(page.sha256, digest(&edited));
    assert_eq!(bank.search("离线包", 8).unwrap().count, 0);
    fs::remove_file(root.join(path)).unwrap();
    assert!(bank.read(path).is_err());
    assert_eq!(bank.search("新版", 8).unwrap().count, 0);
    for i in 99..101 {
        fs::write(directory.join(format!("{i:016x}.md")), "额外记录").unwrap();
    }
    let incomplete = bank.search("不存在", 8).unwrap();
    assert_eq!((incomplete.count, incomplete.partial, incomplete.unavailable), (0, true, 0));
}

#[test]
fn recall_bounds_the_escaped_result_and_keeps_the_original_hash() {
    let f = Fixture::new();
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    fs::create_dir(f.0.join("personal")).unwrap();
    let text = format!("# 预算\n\n回执{}", "\"\n\\💡".repeat(2400));
    for i in 0..20 {
        fs::write(f.0.join(format!("personal/{i:016x}.md")), &text).unwrap();
    }
    let result = bank.search("回执", 20).unwrap();
    assert!(result.partial && result.count > 0 && result.count < 20);
    assert_eq!(result.count, result.hits.len());
    let page = bank.read(&result.hits[0].path).unwrap();
    assert!(page.truncated && text.starts_with(&page.content) && page.content.contains("回执"));
    assert_eq!(page.sha256, digest(&text));
    for value in [json!(result), json!(page)] {
        assert!(serde_json::to_vec(&value.to_string()).unwrap().len() <= 4096);
    }
}

#[test]
fn recall_does_not_expose_personal_files_outside_the_editor_limit() {
    let f = Fixture::new();
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    fs::create_dir(f.0.join("personal")).unwrap();
    let path = "personal/0000000000000001.md";
    let text = format!("marker {}", "x".repeat(33 * 1024 - 7));
    fs::write(f.0.join(path), &text).unwrap();
    assert_eq!(bank.read(path).unwrap().total_bytes, 33 * 1024);
    assert_eq!(bank.search("marker", 1).unwrap().count, 1);
    fs::write(f.0.join(path), format!("{text}x")).unwrap();
    assert!(bank.read(path).is_err());
    let result = bank.search("marker", 1).unwrap();
    assert_eq!((result.count, result.unavailable, result.partial), (0, 1, true));
}

fn personal(f: &Fixture, id: u64, body: &str) -> String {
    fs::create_dir_all(f.0.join("personal")).unwrap();
    let path = format!("personal/{id:016x}.md");
    fs::write(f.0.join(&path), body).unwrap();
    path
}

#[test]
fn recall_holds_the_user_subject_across_broader_model_queries_and_raw_reads() {
    let f = Fixture::new();
    let target = personal(&f, 1, "# RyDev 升级记录\n更新失败，恢复校验码为 A123。");
    let wrong = personal(&f, 2, "# Ray 维护记录\n更新失败，恢复校验码为 B123。");
    let bank = recall::Bank::new(&f.0, Some("personal"))
        .unwrap()
        .with_context(Some("RyDev 更新又失败了，上次怎么恢复的？"))
        .unwrap();
    for query in ["校验码", "更新失败", "恢复", "RyDev 更新失败"] {
        let result = bank.search(query, 8).unwrap();
        assert_eq!(result.count, 1, "{query}");
        assert_eq!(result.hits[0].path, target);
    }
    assert!(bank.read(&wrong).is_err());
    fs::remove_file(f.0.join(target)).unwrap();
    assert_eq!(bank.search("校验码", 8).unwrap().count, 0);
    assert!(bank.read(&wrong).is_err());
    let direct = recall::Bank::new(&f.0, Some("personal")).unwrap();
    assert_eq!(direct.search("RyDev 更新失败", 8).unwrap().count, 0);
    assert!(direct.read(&wrong).is_ok());
}

#[test]
fn recall_distinguishes_homonyms_and_refuses_untyped_mixes() {
    let f = Fixture::new();
    let data = ["设备", "项目", "人员"];
    let paths: Vec<_> = data
        .iter()
        .enumerate()
        .map(|(i, kind)| personal(&f, i as u64, &format!("# {kind}：Atlas\n端口：{}", 1100 + i)))
        .collect();
    let mixed = personal(&f, 4, "# 测试\n设备：Atlas\n端口：22\n设备：Nova\n版本：3");
    let quote = personal(&f, 5, "# 项目：Orion\n端口：8500\n> 设备：Atlas");
    let untyped = personal(&f, 6, "# Atlas\n端口：9000");
    for (i, kind) in data.iter().enumerate() {
        let context = format!("{kind} Atlas 的端口是多少");
        let bank = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(&context)).unwrap();
        let results = bank.search("端口", 8).unwrap();
        assert_eq!(results.count, 1, "{kind}: {results:?}");
        assert_eq!(results.hits[0].path, paths[i]);
        for (j, path) in paths.iter().enumerate() {
            assert_eq!(bank.read(path).is_ok(), i == j)
        }
        for path in [&mixed, &quote, &untyped] {
            assert!(bank.read(path).is_err())
        }
    }
    let unknown = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("Atlas 的端口？")).unwrap();
    assert_eq!(unknown.search("端口", 8).unwrap().count, 0);
    assert!(unknown.read(&paths[0]).is_err());
}

#[test]
fn recall_explicit_correction_expiry_and_equal_conflicts_apply_before_ranking() {
    let f = Fixture::new();
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    let old = personal(&f, 1, "# Atlas\n端口：8111\n日期：2020-10-10");
    let current = personal(&f, 2, "# 设备：Atlas\n服务端口改为8222。");
    let future = personal(&f, 3, "# 设备：Atlas\n端口：8333\n生效日期：2999-01-01");
    let query = personal(&f, 4, "# 设备：Atlas\n端口：8444？\n状态：更正");
    assert!(bank.read(&old).is_err());
    assert!(bank.read(&current).is_ok());
    assert!(bank.read(&future).is_err());
    assert_eq!(bank.search("8111", 5).unwrap().count, 0);
    fs::remove_file(f.0.join(query)).unwrap();
    let other = personal(&f, 5, "# 设备：Atlas\n端口：8555\n状态：更正");
    let result = bank.search("端口", 8).unwrap();
    assert!(result.hits.is_empty());
    assert_eq!(result.conflicts.len(), 1);
    assert_eq!(result.conflicts[0].paths.len(), 2);
    assert!(bank.read(&current).is_err() && bank.read(&other).is_err());
    let json = serde_json::to_string(&result).unwrap();
    assert!(!json.contains("8222") && !json.contains("8555"));
    fs::remove_file(f.0.join(&other)).unwrap();
    personal(&f, 2, "# 设备：Atlas\n端口：8222\n状态：更正\n有效至：2022-08-01");
    assert!(bank.read(&old).is_err() && bank.read(&current).is_err());
    assert_eq!(bank.search("端口", 8).unwrap().count, 0);
}

#[test]
fn recall_compares_current_versions_of_project_and_person_facts() {
    let f = Fixture::new();
    let project = personal(&f, 1, "# 项目：星桥\n默认分支：dev\n生效：2025-01-01");
    let revised = personal(&f, 2, "# 项目：星桥\n默认分支：main\n生效：2025-02-01");
    let person = personal(&f, 3, "# 人员：张三\n偏好：邮件");
    let another = personal(&f, 4, "# 人员：张三\n偏好：短信");
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    assert!(bank.read(&project).is_err());
    assert_eq!(bank.search("项目星桥的默认分支", 2).unwrap().hits[0].path, revised);
    assert!(bank.read(&person).is_err() && bank.read(&another).is_err());
    assert_eq!(bank.search("张三的偏好", 1).unwrap().conflicts[0].field, "偏好");
    personal(&f, 4, "# 人员：张三\n偏好：短信\n状态：更正");
    assert_eq!(bank.search("张三的偏好", 1).unwrap().hits[0].path, another);
}

#[test]
fn recall_derives_a_lesson_from_two_independent_reports_and_invalidates_it() {
    let f = Fixture::new();
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    let report = |id, task, action, result| {
        personal(&f, id, &format!("# 设备：Maple\n任务：{task}\n条件：升级失败\n措施：{action}\n结果：{result}"))
    };
    let collect = || bank.search("升级失败", 8).unwrap().hits.into_iter().filter_map(|h| h.lesson).collect::<Vec<_>>();
    let a = report(1, "INC-1", "离线恢复", "成功");
    let b = report(2, "INC-1", "离线恢复", "成功");
    assert!(collect().is_empty());
    assert!(bank.search("升级失败", 8).unwrap().hits.iter().all(|h| h.supporting_tasks == Some(1)));
    personal(&f, 2, "# 设备：Maple\n工单 INC-2：升级失败，使用离线恢复后恢复正常。");
    let lesson = collect().pop().unwrap();
    assert_eq!(lesson.action, "离线恢复");
    assert_eq!(lesson.condition, "升级失败");
    assert_eq!(lesson.sources.len(), 2);
    assert_ne!(lesson.sources[0].task, lesson.sources[1].task);
    for witness in lesson.sources {
        assert!(witness.path == a || witness.path == b);
        assert_eq!(witness.sha256, bank.read(&witness.path).unwrap().sha256);
    }
    let negative = report(3, "INC-3", "离线恢复", "未解决");
    assert!(collect().is_empty());
    assert!(bank.search("升级失败", 8).unwrap().hits.iter().all(|h| h.supporting_tasks.is_none()));
    report(3, "INC-3", "网络恢复", "成功");
    assert!(collect().is_empty());
    fs::remove_file(f.0.join(negative)).unwrap();
    assert_eq!(collect().len(), 1);
    fs::remove_file(f.0.join(b)).unwrap();
    assert!(collect().is_empty());
}

#[test]
fn compound_entities_scope_facts_by_both_project_and_host() {
    let f = Fixture::new();
    let a = personal(&f, 1, "# 项目：Aster\n设备：Atlas\n端口：22");
    let b = personal(&f, 2, "# 项目：Aster\n设备：Nova\n端口：23\n对比设备 Atlas");
    let mixed = personal(&f, 3, "# 项目：Aster\n设备：Atlas\n端口：24\n设备：Nova\n版本：3");
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    assert!(bank.read(&a).is_ok() && bank.read(&b).is_ok() && bank.read(&mixed).is_err());
    let bank = bank.with_context(Some("项目 Aster 的设备 Atlas 端口")).unwrap();
    assert!(bank.read(&a).is_ok() && bank.read(&b).is_err());
    let new = personal(&f, 4, "# 设备：Atlas\n项目：Aster\n端口改为25。");
    assert!(bank.read(&a).is_err() && bank.read(&new).is_ok());
}

#[test]
fn broad_queries_do_not_drop_the_second_error_code() {
    let f = Fixture::new();
    let target = personal(&f, 1, "# 设备：Atlas\n错误 E42 ERR_TIMEOUT 的恢复步骤");
    let wrong = personal(&f, 2, "# 设备：Atlas\n错误 E420 ERR_TIMEOUT 的恢复步骤");
    let bank = recall::Bank::new(&f.0, Some("personal"))
        .unwrap()
        .with_context(Some("设备 Atlas 的 ERR_TIMEOUT E42 如何恢复"))
        .unwrap();
    assert!(bank.read(&target).is_ok() && bank.read(&wrong).is_err());
    assert_eq!(bank.search("恢复", 8).unwrap().count, 1);
}

#[test]
fn a_mixed_report_cannot_manufacture_a_second_success() {
    let f = Fixture::new();
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    personal(&f, 1, "# 设备：Maple\n任务：T1\n条件：升级失败\n措施：离线恢复\n结果：成功");
    for more in ["任务：T1", "结果：失败", "措施：重装"] {
        personal(&f, 2, &format!("# 设备：Maple\n{more}\n任务：T2\n条件：升级失败\n措施：离线恢复\n结果：成功"));
        let result = bank.search("升级失败", 8).unwrap();
        assert_eq!(result.count, 1);
        assert!(result.hits[0].lesson.is_none());
    }
}

#[test]
fn aliases_scope_search_reads_and_facts_without_reassigning_a_recycled_name() {
    let f = Fixture::new();
    let book = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let alias = personal(&f, 1, "# 设备：Alder\n别名：青松、lab-17\n生效：2023-01-01");
    let old = personal(&f, 2, "# 设备：青松\n端口：22\n生效：2024-01-01");
    let current = personal(&f, 3, "# 设备：Alder\n端口：23\n生效：2025-01-01");
    let wrong = personal(&f, 4, "# 设备：Nova\n端口：24");
    for context in ["设备青松的端口", "青松的端口", "设备 LAB-17 的端口"] {
        let b = book(context);
        assert!(b.read(&old).is_err() && b.read(&current).is_ok() && b.read(&wrong).is_err());
        let r = b.search("lab-17 端口", 8).unwrap();
        assert_eq!(r.hits[0].path, current);
        assert!(!serde_json::to_string(&r).unwrap().contains("端口：22"));
    }
    assert_eq!(book("设备 lab-170 的端口").search("端口", 8).unwrap().count, 0);
    personal(&f, 5, "# 设备：Birch\n别名：青松\n生效：2026-01-01");
    let ambiguous = book("设备青松的端口");
    let r = ambiguous.search("端口", 8).unwrap();
    assert!(r.hits.is_empty() && r.conflicts[0].field == "别名");
    assert!(ambiguous.read(&current).is_err());
    personal(&f, 1, "# 设备：Alder\n别名：青松、lab-17\n生效：2023-01-01\n有效至：2025-12-31");
    assert!(ambiguous.read(&old).is_err() && ambiguous.read(&current).is_err());
    assert_eq!(ambiguous.search("端口", 8).unwrap().count, 0);
    fs::remove_file(f.0.join(alias)).unwrap();
    assert!(ambiguous.read(&old).is_err());
}

#[test]
fn aliases_never_cross_types_or_use_quotes_or_expired_names() {
    let f = Fixture::new();
    let d = personal(&f, 1, "# 设备：Vega（又名北星）\n端口：8081");
    let p = personal(&f, 2, "# 项目：Orion\n别名：北星\n端口：8082");
    let hidden = personal(&f, 3, "# 人员：Lin\n> 别名：北星\n邮箱：secret@example.test");
    for (question, path) in [("设备北星的端口", &d), ("项目北星的端口", &p)] {
        let b = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(question)).unwrap();
        let r = b.search("北星 端口", 8).unwrap();
        assert_eq!(r.count, 1, "{r:?}");
        assert_eq!(&r.hits[0].path, path);
        assert!(b.read(&hidden).is_err());
    }
    let b = recall::Bank::new(&f.0, Some("personal")).unwrap();
    assert_eq!(b.search("北星 端口", 8).unwrap().count, 0);
    let expired = personal(&f, 4, "# 设备：Vega\n别名：旧星\n生效：2020-01-01\n有效至：2020-02-01");
    let b = b.with_context(Some("设备旧星的端口")).unwrap();
    assert!(b.read(&d).is_err() && b.read(&expired).is_err());
}

#[test]
fn clearing_an_alias_and_collisions_with_real_names_fail_closed() {
    let f = Fixture::new();
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    personal(&f, 1, "# 设备：Vega\n别名：北星\n生效：2024-01-01");
    let original = personal(&f, 2, "# 设备：Vega\n端口：8081");
    let other = personal(&f, 3, "# 项目：北星\n端口：8082");
    let r = bank("北星的端口").search("端口", 8).unwrap();
    assert!(r.hits.is_empty() && r.conflicts.len() == 1);
    assert!(bank("设备北星的端口").read(&original).is_ok());
    assert!(bank("项目北星的端口").read(&other).is_ok());
    personal(&f, 4, "# 设备：Vega\n别名：无\n状态：更正\n生效：2025-01-01");
    let retired = bank("设备北星的端口");
    assert!(retired.read(&original).is_err() && retired.search("端口", 8).unwrap().hits.is_empty());
    assert!(bank("设备 Vega 的端口").read(&original).is_ok());
}

#[test]
fn conflicted_or_expired_device_contact_must_not_fall_back_to_a_project() {
    let f = Fixture::new();
    personal(&f, 1, "# 设备：Delta\n所属项目：Iris");
    personal(&f, 2, "# 项目：Iris\n负责人：Lin");
    let staff = personal(&f, 3, "# 人员：Lin\n邮箱：lin@example.test");
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let device = bank("设备 Delta 负责人的邮箱");
    personal(&f, 4, "# 设备：Delta\n负责人：Jan");
    personal(&f, 5, "# 设备：Delta\n负责人：Kim");
    for extra in ["", "\n状态：撤销\n生效：2024-01-01", "\n有效至：2025-01-01\n生效：2024-01-01"] {
        personal(&f, 5, &format!("# 设备：Delta\n负责人：Kim{extra}"));
        assert!(device.read(&staff).is_err());
        assert!(!device.search("邮箱", 8).unwrap().hits.iter().any(|h| h.path == staff));
        assert!(bank("设备 Delta 所属项目的负责人邮箱").read(&staff).is_ok());
    }
}

#[test]
fn prose_aliases_need_a_local_subject_and_a_current_assertion() {
    let f = Fixture::new();
    let port = personal(&f, 2, "# 设备：Orchid\n端口：8463");
    let book = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    for (s, name) in [
        ("大家平时都叫它兰花。", "兰花"),
        ("这台设备又名“兰花”。", "兰花"),
        ("设备 Orchid 又叫兰花，以前叫小白。", "兰花"),
        ("Orchid is also known as Moondrop.", "Moondrop"),
    ] {
        personal(&f, 1, &format!("# 设备：Orchid\n\n{s}"));
        let q = format!("设备 {name} 的端口");
        let b = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(&q)).unwrap();
        assert!(b.read(&port).is_ok(), "{s}");
        assert_eq!(b.search("端口", 8).unwrap().hits[0].path, port);
        assert!(book("设备小白的端口").read(&port).is_err());
    }
    for s in [
        "可能改叫兰花。",
        "如果它又叫兰花。",
        "它不再叫兰花。",
        "设备 Other 又名兰花。",
        "这台设备又名兰花吗？",
        "据说它又名兰花。",
        "示例：又名兰花。",
        "另一个设备 Delta 已上线。它又叫兰花。",
        "设备 Delta 需要维护。\n\n大家都叫它兰花。",
        "设备 Delta 又名兰花。它属于项目 Iris。",
        "以前叫兰花。",
        "> 这台设备又名兰花。",
    ] {
        personal(&f, 1, &format!("# 设备：Orchid\n\n{s}"));
        let b = book("设备兰花的端口");
        assert!(b.read(&port).is_err() && b.search("端口", 8).unwrap().hits.is_empty(), "{s}");
    }
    personal(&f, 1, "# 设备：Orchid\n大家平时都叫它兰花。");
    personal(&f, 3, "# 设备：Orchid\n它现在改叫白兰。");
    assert!(book("设备兰花的端口").read(&port).is_err());
    assert!(book("设备白兰的端口").read(&port).is_ok());
    personal(&f, 4, "# 设备：Nova\n大家都叫它白兰。");
    let r = book("设备白兰的端口").search("端口", 8).unwrap();
    assert!(r.hits.is_empty() && r.conflicts[0].field == "别名");
}

#[test]
fn three_edges_consume_the_requested_route_once_and_require_complete_evidence() {
    let f = Fixture::new();
    let project = personal(&f, 1, "# 项目：Comet\n这个服务部署在设备 Birch。");
    let host = personal(&f, 2, "# 设备：Birch\n归属项目：Infra");
    let source = personal(
        &f,
        3,
        &format!(
            "# 项目：Infra\nMina 只是文档里提到的名字。\n{}\n负责人：Mina\n部署主机：Red",
            "背景资料。".repeat(120)
        ),
    );
    let contact = personal(&f, 4, "# 人员：Mina\n邮箱：mina@example.test");
    let direct = personal(&f, 5, "# 项目：Comet\n负责人：June");
    personal(&f, 8, "# 项目：Comet\n邮箱：group@example.test");
    let wrong = personal(&f, 6, "# 人员：June\n邮箱：june@example.test");
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let b = bank("项目 Comet 所在主机出现故障，该给谁发邮件？");
    let r = b.search("邮箱", 8).unwrap();
    assert_eq!(r.hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&project, &host, &source, &contact], "{r:?}");
    assert!(r.hits[2].snippet.contains("负责人：Mina"));
    assert!(b.read(&contact).is_ok() && b.read(&wrong).is_err() && b.read(&direct).is_err());
    let short = b.search("Comet", 3).unwrap();
    assert!(short.partial && short.hits.is_empty());
    assert!(bank("项目 Comet 的负责人邮箱").read(&wrong).is_ok());
    personal(&f, 7, "# 设备：Birch\n负责人：June");
    let explicit = bank("项目 Comet 的部署主机所属项目的负责人邮箱是什么？");
    assert!(explicit.read(&contact).is_ok() && explicit.read(&wrong).is_err());
    personal(&f, 2, "# 设备：Birch\n所属项目：Comet");
    assert!(explicit.search("邮箱", 8).unwrap().hits.is_empty());
    fs::remove_file(f.0.join(host)).unwrap();
    assert!(explicit.read(&wrong).is_err() && explicit.read(&contact).is_err());
}

#[test]
fn relation_witnesses_and_problem_constraints_apply_to_each_hop() {
    let f = Fixture::new();
    let project = personal(&f, 1, "# 项目：Iris\n服务运行在设备 兰花。");
    let binding = personal(&f, 2, "# 设备：Orchid\n大家平时都叫它兰花。");
    let disk = personal(&f, 3, "# 设备：Orchid\n症状：磁盘空间不足\n恢复方式：清理旧日志");
    let book = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let b = book("项目 Iris 上不了网怎么恢复？");
    assert!(b.search("恢复", 8).unwrap().hits.is_empty() && b.read(&disk).is_err());
    let general = book("项目 Iris 如何恢复？");
    let r = general.search("恢复", 8).unwrap();
    assert_eq!(r.hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&project, &binding, &disk], "{r:?}");
    fs::remove_file(f.0.join(binding)).unwrap();
    assert!(general.read(&disk).is_err());
    personal(&f, 1, "# 项目：Iris\n另一个项目 Orion 已上线。该项目又名北星。它部署在设备 Orchid。");
    assert!(general.read(&disk).is_err());
}

#[test]
fn transport_and_failure_scoping_respects_contrast_and_negative_clauses() {
    let f = Fixture::new();
    let wifi = personal(&f, 1, "# 设备：Falcon\n有线网络正常，但无线网络断开时要重新配对接入点。");
    let wired = personal(&f, 2, "# 设备：Falcon\n症状：有线网络断开\n断网时重启交换机。");
    let login = personal(&f, 3, "# 设备：Falcon\n网络正常，登录失败，重置密码恢复。");
    let mem = personal(&f, 4, "# 设备：Falcon\n内存空间不足时先停止闲置任务。");
    let disk = personal(&f, 5, "# 设备：Falcon\n磁盘容量不足时归档文件。");
    let ro = personal(&f, 6, "# 设备：Falcon\n文件系统挂载成只读模式，无法写入文件。");
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    for (q, path) in [
        ("设备 Falcon 的 Wi-Fi 又连不上了，怎么处理？", &wifi),
        ("设备 Falcon 断网了，用的是网线，如何处理？", &wired),
        ("设备 Falcon 不是断网，而是登不上账号，怎么处理？", &login),
        ("设备 Falcon 内存耗尽了", &mem),
        ("设备 Falcon 连新照片都存不下了", &disk),
        ("设备 Falcon 磁盘只读，怎么办？", &ro),
    ] {
        let b = bank(q);
        let r = b.search("Falcon", 8).unwrap();
        assert_eq!(r.hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [path], "{q}: {r:?}");
        for p in [&wifi, &wired, &login, &mem, &disk, &ro] {
            assert_eq!(b.read(p).is_ok(), p == path, "{q}: {p}");
        }
    }
    fs::remove_file(f.0.join(wifi)).unwrap();
    let b = bank("设备 Falcon 的 Wi-Fi 连不上");
    assert!(b.search("Falcon", 8).unwrap().hits.is_empty() && b.read(&wired).is_err());
}

#[test]
fn unrelated_version_corrections_and_overlapping_names_do_not_widen_lookup() {
    let f = Fixture::new();
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let short = personal(&f, 1, "# 设备：青松\n端口：22");
    let long = personal(&f, 2, "# 设备：青松二号\n端口：23");
    let b = bank("青松二号的端口是多少？");
    assert!(b.read(&long).is_ok() && b.read(&short).is_err());
    assert_eq!(b.search("端口", 8).unwrap().count, 1);
    assert_eq!(bank("设备青松和设备青松二号的端口").search("端口", 8).unwrap().count, 2);
    personal(&f, 3, "# 项目：Iris\n部署主机：Delta");
    let own = personal(&f, 4, "# 设备：Delta\n版本：1");
    let alien = personal(&f, 5, "# 设备：Delta\n设备 Atlas 的版本改为9。");
    let b = bank("项目 Iris 的版本是多少？");
    assert!(b.read(&own).is_ok() && b.read(&alien).is_err());
    assert_eq!(b.search("版本", 8).unwrap().hits[1].path, own);
}

#[test]
fn repeated_outcomes_need_independent_current_sources_and_preserve_qualifiers() {
    let f = Fixture::new();
    let bank = recall::Bank::new(&f.0, Some("personal")).unwrap();
    let report = |n, id: &str, condition: &str, action: &str, outcome: &str| {
        personal(&f, n, &format!("# 设备：Pine\n经历编号：{id}\n场景：{condition}\n做法：{action}\n效果：{outcome}"))
    };
    let repeated = || bank.search("Pine", 8).unwrap().hits.iter().any(|h| h.lesson.is_some());
    report(1, "A", "更新失败", "离线恢复", "有效");
    for (id, condition, action) in [
        ("A", "升级失败", "离线还原"),
        ("B", "v2 升级失败", "离线恢复"),
        ("B", "并非升级失败", "离线恢复"),
        ("B", "升级失败", "不要离线恢复"),
    ] {
        report(2, id, condition, action, "奏效");
        assert!(!repeated());
    }
    let old = report(2, "B", "升级失败", "离线还原", "失败\n生效：2022-06-03");
    assert!(!repeated());
    report(3, "B", "更新未成功", "离线还原", "成功\n状态：更正\n生效：2022-06-04");
    assert!(repeated());
    assert!(bank.read(&old).is_err());
    personal(&f, 4, "# 设备：Pine\n场景：升级失败\n效果：未解决");
    assert!(!repeated());
    personal(&f, 4, "# 设备：Pine\n任务：B\n条件：更新失败\n状态：撤销\n日期：2023-01-01");
    assert!(!repeated());
    assert!(bank.read(&old).is_err());
    report(1, "A", "重跑", "run -x", "成功");
    report(2, "B", "重跑", "run -X", "成功");
    assert!(!repeated());
}

#[test]
fn personal_time_is_chosen_by_the_user_and_never_revives_a_retraction() {
    let f = Fixture::new();
    let old = personal(&f, 1, "# 迁居\n我住在台南。\n生效：2023-01-01");
    let new = personal(&f, 2, "# 迁居\n我现在住在新竹。\n生效：2025-01-01");
    let bank = |question| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(question)).unwrap();
    let current = bank("我现在住在哪里？");
    let past = bank("截至2024-06-01，我当时住在哪？");
    assert_eq!(current.search("截至2024-06-01，台南", 5).unwrap().hits[0].path, new);
    assert!(current.read(&old).is_err());
    assert_eq!(past.search("新竹", 5).unwrap().hits[0].path, old);
    assert!(past.read(&new).is_err());
    for question in [
        "截至2021-01-01，我住在哪？",
        "截至2024-02-30，我住在哪？",
        "截至2099-12-31，我住在哪？",
        "截至2024-01-01，截至2025-02-10，我住在哪？",
    ] {
        assert!(bank(question).search("住在", 5).unwrap().hits.is_empty());
    }
    for status in ["状态：更正", "状态：撤销", "有效至：2025-03-01"] {
        personal(&f, 2, &format!("# 迁居\n我现在住在新竹。\n生效：2025-01-01\n{status}"));
        assert!(past.search("住在", 5).unwrap().hits.is_empty());
        assert!(past.read(&old).is_err());
    }
}

#[test]
fn situations_and_arbitrary_properties_do_not_replace_each_other() {
    let f = Fixture::new();
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let trip = personal(&f, 1, "# 出行\n我出差时喜欢靠窗的座位。");
    let commute = personal(&f, 2, "# 出行\n我通勤时喜欢靠过道的座位。");
    let hobby = personal(&f, 3, "# 日记\n我在排练的时候更喜欢安静的地方。");
    personal(&f, 4, "# 日记\n> 我出差时喜欢去餐车。\n我出差时喜欢什么？\n假如我出差时喜欢站着。");
    for (q, path) in [("我出差时喜欢坐哪儿？", &trip), ("我通勤时喜欢什么？", &commute), ("我排练时偏爱哪里？", &hobby)]
    {
        let hits = bank(q).search("喜欢", 8).unwrap().hits;
        assert_eq!(hits.len(), 1, "{q}");
        assert_eq!(&hits[0].path, path);
    }
    assert!(bank("我出差时喜欢什么？").read(&commute).is_err());
    assert!(bank("我度假时喜欢什么？").search("喜欢", 8).unwrap().hits.is_empty());
    let a = personal(&f, 5, "# 人员：远航\n事实.常用笔名：听潮\n日期：2022-01-01");
    let b = personal(&f, 6, "# 人员：远航\n事实.常用笔名：南山\n日期：2025-01-01");
    assert_eq!(bank("截至2024年6月1日，远航的常用笔名是什么？").search("笔名", 5).unwrap().hits[0].path, a);
    assert_eq!(bank("远航的常用笔名是什么？").search("笔名", 5).unwrap().hits[0].path, b);
    let me = personal(&f, 7, "# 生活\n我的咖啡研磨度是中细。");
    assert_eq!(bank("我的咖啡研磨度是什么？").search("咖啡", 5).unwrap().hits[0].path, me);
}

#[test]
fn relative_requires_both_pages_and_cannot_be_disambiguated_by_a_tool() {
    let f = Fixture::new();
    let book = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("我的姐姐生日是哪一天？")).unwrap();
    let who = personal(&f, 1, "# 家庭\n我的姐姐叫明月。");
    let date = personal(&f, 2, "# 人员：明月\n生日：六月十五日");
    let other = personal(&f, 3, "# 人员：云霞\n关系：我的同事\n生日：二月八日");
    let hits = book.search("生日", 5).unwrap().hits;
    assert_eq!(hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&who, &date]);
    assert!(book.read(&other).is_err());
    assert!(book.search("云霞", 5).unwrap().hits.is_empty());
    let short = book.search("生日", 1).unwrap();
    assert!(short.hits.is_empty() && short.partial);
    personal(&f, 3, "# 人员：云霞\n关系：我的姐姐\n生日：二月八日");
    assert!(book.search("明月", 5).unwrap().hits.is_empty());
    assert!(book.read(&date).is_err());
    personal(&f, 3, "# 人员：云霞\n关系：我的同事\n生日：二月八日");
    fs::remove_file(f.0.join(who)).unwrap();
    assert!(book.search("生日", 5).unwrap().hits.is_empty());
    assert!(book.read(&date).is_err());
}

#[test]
fn disputed_role_and_unparsed_time_do_not_fall_back_to_a_different_witness() {
    let f = Fixture::new();
    let bank = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let wrong = personal(&f, 1, "# 人员：云霞\n关系：我的同事\n生日：二月八日");
    let who = personal(&f, 2, "# 亲友\n我的姐姐叫明月。");
    let date = personal(&f, 3, "# 人员：明月\n生日：六月十五日");
    for q in ["我姐姐生日是哪一天？", "请问我的姐姐生日是哪一天？"] {
        let b = bank(q);
        assert!(b.read(&wrong).is_err());
        let hits = b.search("生日", 4).unwrap().hits;
        assert_eq!(hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&who, &date]);
    }
    personal(&f, 1, "# 人员：云霞\n关系：我的姐姐\n生日：二月八日");
    personal(&f, 4, "# 亲友\n我的姐姐叫晨曦。");
    let b = bank("我姐姐生日是哪一天？");
    assert!(b.read(&wrong).is_err());
    assert!(b.search("生日", 4).unwrap().hits.is_empty());
    personal(&f, 5, "# 日记\n我住在新竹。\n生效：2024-06-01T20:00:00Z");
    for q in ["截至2024-06-01 08:00，我住在哪？", "截至2024-06-01至2024-06-30，我住在哪？"] {
        assert!(bank(q).search("住在", 5).unwrap().hits.is_empty());
    }
}

#[test]
fn adverse_evidence_precedes_the_success_even_when_only_one_hit_fits() {
    let f = Fixture::new();
    let b = recall::Bank::new(&f.0, Some("personal"))
        .unwrap()
        .with_context(Some("设备 Cedar 更新失败了。以前的处理方法有充分依据吗？"))
        .unwrap();
    for id in 1..=2 {
        personal(&f, id, &format!("# 设备：Cedar\n任务：QP-{id}\n条件：更新失败\n措施：离线恢复\n结果：成功"));
    }
    let failed =
        personal(&f, 3, "# 设备：Cedar\n任务：QP-3\n条件：升级未成功\n措施：离线还原\n结果：未解决\n生效：2023-04-01");
    for q in ["Cedar 更新失败", "离线恢复", "Cedar"] {
        let page = b.search(q, 1).unwrap();
        assert_eq!(page.hits[0].path, failed, "{q}");
        assert!(page.hits[0].snippet.contains("未解决"));
        assert!(page.hits[0].lesson.is_none());
    }
}

#[test]
fn decisions_use_current_role_and_applicable_preferences_only() {
    let f = Fixture::new();
    let b = |q| recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(q)).unwrap();
    let trip = personal(&f, 1, "# 出行\n我出差时喜欢靠窗的座位。");
    let commute = personal(&f, 2, "# 习惯\n我通勤时喜欢靠过道的座位。");
    let who = personal(&f, 3, "# 身边人\n我的摄影搭档叫望舒。");
    let food = personal(&f, 4, "# 人员：望舒\n事实.饮食禁忌：不吃花生");
    let wrong = personal(&f, 5, "# 人员：鸣风\n关系：我的邻居\n事实.饮食禁忌：不吃洋葱");
    for (q, wanted) in [
        ("下周我要出差了，订车票选什么座位合适？", vec![&trip]),
        ("我不出差，今天在通勤，帮我选座位。", vec![&commute]),
        ("帮我给同事选一个出差的座位。", vec![]),
        ("我通勤和出差，帮我选座位。", vec![]),
    ] {
        let hits = b(q).search("座位", 5).unwrap().hits;
        assert_eq!(hits.iter().map(|h| &h.path).collect::<Vec<_>>(), wanted);
    }
    let ticket = b("下周我要出差了，订车票选什么座位合适？");
    let hotel = personal(&f, 6, "# 日记\n我出差时喜欢安静的酒店。\n生效：2025-01-01");
    assert_eq!(ticket.search("座位", 2).unwrap().hits[0].path, trip);
    assert!(ticket.read(&hotel).is_err());
    assert_eq!(b("我出差时喜欢哪种酒店？").search("酒店", 2).unwrap().hits[0].path, hotel);
    fs::remove_file(f.0.join(&trip)).unwrap();
    assert!(ticket.search("座位", 2).unwrap().hits.is_empty());
    assert!(ticket.read(&commute).is_err());
    assert!(b("我出差时喜欢什么座位？").search("座位", 2).unwrap().hits.is_empty());
    let ask = "我摄影搭档今晚来家里做客，备菜要避开什么？";
    for q in [ask, "我的摄影搭档有什么饮食禁忌？"] {
        let hits = b(q).search("饮食禁忌", 5).unwrap().hits;
        assert_eq!(hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&who, &food]);
        assert!(b(q).read(&wrong).is_err());
    }
    fs::remove_file(f.0.join(who)).unwrap();
    assert!(b(ask).search("饮食禁忌", 5).unwrap().hits.is_empty());
    assert!(b(ask).read(&food).is_err());
}

#[test]
fn removed_untyped_alias_does_not_turn_into_a_bank_wide_attribute_search() {
    let f = Fixture::new();
    let original = personal(&f, 1, "# 设备：Alder\n别名：青松\n端口：7421");
    personal(&f, 2, "# 设备：Nova\n端口：9331");
    let b = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("青松的端口是多少？")).unwrap();
    assert_eq!(b.search("端口", 8).unwrap().count, 1);
    personal(&f, 1, "# 设备：Alder\n别名：云杉\n端口：7421");
    assert!(b.read(&original).is_err());
    for q in ["青松 端口", "端口", "Alder"] {
        assert!(b.search(q, 8).unwrap().hits.is_empty(), "{q}");
    }
}

#[test]
fn operational_paraphrases_reject_other_symptoms_on_the_same_device() {
    let f = Fixture::new();
    let offline = personal(&f, 1, "# 设备：Raven7\n无法连接时优先排查网线是否松动。");
    let disk = personal(&f, 2, "# 设备：Raven7\n磁盘容量不足时归档历史日志。\n核验码：D745");
    personal(&f, 3, "# 设备：Birch\n上不了网时重启设备。");
    for (question, term, target) in [
        ("设备 Raven7 又上不了网了，该从哪儿查起？", "上不了网 怎么办", &offline),
        ("设备 Raven7 没有地方放新文件了。", "没有地方放新文件", &disk),
    ] {
        let bank = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some(question)).unwrap();
        for q in [term, "Raven7"] {
            let r = bank.search(q, 8).unwrap();
            assert_eq!(r.count, 1, "{q}: {r:?}");
            assert_eq!(&r.hits[0].path, target);
        }
    }
    fs::remove_file(f.0.join(offline)).unwrap();
    let bank =
        recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("设备 Raven7 又上不了网了")).unwrap();
    assert_eq!(bank.search("Raven7", 8).unwrap().count, 0);
    assert_eq!(bank.search("Raven7 上不了网", 8).unwrap().count, 0);
    assert_eq!(bank.search("设备 记录 核验码", 8).unwrap().count, 0);
    assert!(bank.read(&disk).is_err());
    let neutral = recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("设备 Raven7 的记录")).unwrap();
    assert!(neutral.read(&disk).is_ok());
}

#[test]
#[ignore = "requires MORROW_RECALL_MODEL_DIR"]
fn multilingual_recall_can_find_a_note_without_a_shared_term() {
    let f = Fixture::new();
    let night = personal(&f, 1, "# 设备：Maple\non call at night");
    personal(&f, 2, "# 设备：Maple\n食堂午餐");
    personal(&f, 3, "# 设备：Birch\n夜间值班人员");
    let bank =
        recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("设备 Maple 夜间值班人员？")).unwrap();
    for q in ["夜间值班人员", "Maple"] {
        let r = bank.search(q, 8).unwrap();
        assert_eq!(r.count, 1, "{q}: {r:?}");
        assert_eq!(r.hits[0].path, night);
    }
}

#[test]
fn multi_hop_lookup_requires_current_support_and_respects_all_bounds() {
    let f = Fixture::new();
    let device = personal(&f, 1, "# 设备：Lynx\n别名：蓝猫\n所属项目：Iris");
    let project = personal(&f, 2, "# 项目：Iris\n负责人：Lin");
    let owner = personal(&f, 3, "# 人员：Lin\n邮箱：lin@example.test");
    let decoy = personal(&f, 4, "# 人员：Jan\n邮箱：other@example.test");
    let unrelated = personal(&f, 5, "# 人员：Lin\n偏好：短信");
    let bank = recall::Bank::new(&f.0, Some("personal"))
        .unwrap()
        .with_context(Some("设备蓝猫出了故障该给谁发邮件？"))
        .unwrap();
    let r = bank.search("邮箱", 8).unwrap();
    assert_eq!(r.hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&device, &project, &owner], "{r:?}");
    assert!(bank.read(&owner).is_ok() && bank.read(&decoy).is_err() && bank.read(&unrelated).is_err());
    let too_short = bank.search("邮箱", 2).unwrap();
    assert!(too_short.partial && too_short.hits.is_empty());
    personal(&f, 6, "# 项目：Iris\n负责人：Jan");
    assert!(bank.read(&owner).is_err() && bank.read(&decoy).is_err());
    personal(&f, 6, "# 项目：Iris\n负责人：Jan\n状态：更正");
    assert!(bank.read(&owner).is_err() && bank.read(&decoy).is_ok());
    fs::remove_file(f.0.join(device)).unwrap();
    assert!(bank.read(&decoy).is_err());
}

#[test]
fn prose_relations_and_scoped_deployments_do_not_bleed_into_other_projects() {
    let f = Fixture::new();
    let source = personal(&f, 1, "# 项目：Iris\n服务运行在设备 Delta。");
    let target = personal(&f, 2, "# 设备：Delta\n服务端口：8432");
    let other = personal(&f, 3, "# 项目：Other\n设备：Delta\n服务端口：9999");
    let bank =
        recall::Bank::new(&f.0, Some("personal")).unwrap().with_context(Some("项目 Iris 监听哪个端口？")).unwrap();
    let r = bank.search("端口", 8).unwrap();
    assert_eq!(r.hits.iter().map(|h| &h.path).collect::<Vec<_>>(), [&source, &target], "{r:?}");
    assert!(bank.read(&other).is_err());
    for clause in [
        "服务不再部署在设备 Delta。",
        "项目 Other 运行在设备 Delta。",
        "服务不是部署在设备 Delta。",
        "服务目前尚未部署在设备 Delta。",
    ] {
        personal(&f, 1, &format!("# 项目：Iris\n{clause}"));
        assert!(bank.read(&target).is_err(), "{clause}");
    }
    personal(&f, 1, "# 项目：Iris\n服务部署在设备 Delta。\n有效至：2023-03-15");
    assert!(bank.read(&target).is_err());
}

#[test]
fn recall_never_opens_unlisted_paths_or_links() {
    let f = Fixture::new();
    let root = &f.0;
    let bank = recall::Bank::new(root, Some("personal")).unwrap();
    for invalid in ["", "../outside", "notes", "NOTES", "x/y", "x\\y", ".hidden"] {
        assert!(recall::Bank::new(root, Some(invalid)).is_err());
    }
    let directory = root.join("personal");
    fs::create_dir(&directory).unwrap();
    fs::write(root.join("other.md"), "私有内容").unwrap();
    fs::hard_link(root.join("other.md"), directory.join("0000000000000001.md")).unwrap();
    for path in ["INDEX.md", "other.md", "personal/../other.md", "personal/0000000000000001.md", "personal/x.md"] {
        assert!(bank.read(path).is_err(), "{path}");
    }
    assert_eq!(bank.search("私有内容", 8).unwrap().unavailable, 1);
    assert!(bank.search(" ", 1).is_err());
    assert!(bank.search(&"中".repeat(201), 1).is_err());
    assert!(bank.search("字段", 0).is_err());
    assert!(bank.search("字段", 21).is_err());
}

#[test]
fn resolves_closest_git_root_without_creating_and_respects_global_override() {
    let f = Fixture::new();
    let outer = f.0.join("repo");
    let inner = outer.join("nested");
    let cwd = inner.join("src");
    fs::create_dir_all(&cwd).unwrap();
    fs::create_dir(outer.join(".git")).unwrap();
    fs::write(inner.join(".git"), "gitdir: somewhere").unwrap();
    let global = f.0.join("existing-global");
    let roots = resolve(&f.0.join("state"), &cwd, Some(&global)).unwrap();
    assert_eq!(roots.project_knowledge, inner.join("docs/knowledge"));
    assert_eq!(roots.global_knowledge, global);
    assert_eq!(roots.project_skills, inner.join(".handwave/skills"));
    assert!(!roots.environment_dir.exists());
    let missing = catalog(&roots).unwrap();
    assert_eq!(missing["indexes"][0]["status"], "missing");
    assert!(!roots.environment_dir.exists());
}

#[test]
fn canonicalized_runtime_cwd_initializes_catalogs_and_reuses_regular_notes() {
    let f = Fixture::new();
    let cwd = fs::canonicalize(&f.0).unwrap();
    let roots = resolve(&f.0.join("state"), &cwd, None).unwrap();
    initialize(&roots).unwrap();
    assert!(catalog(&roots).unwrap()["indexes"].as_array().unwrap().iter().all(|row| row["status"] == "available"));
    let note = write_note(&roots, "canonical-runtime", None);
    let path = note["entry"]["path"].as_str().unwrap();
    let reader = tool(roots.clone(), "knowledge_read");
    let response = reader.perform(json!({"scope":"project","path":path}), &CancellationToken::new()).unwrap();
    assert_eq!(response["sha256"], note["entry"]["sha256"]);
    assert_eq!(response["status"], "draft");
    let outside = f.0.join("outside.md");
    fs::write(&outside, "outside inode must not be read or changed").unwrap();
    fs::hard_link(&outside, roots.project_knowledge.join("linked-inode.md")).unwrap();
    assert!(reader.perform(json!({"scope":"project","path":"linked-inode.md"}), &CancellationToken::new()).is_err());
    assert_eq!(fs::read_to_string(outside).unwrap(), "outside inode must not be read or changed");
}

#[test]
fn initialization_preserves_existing_index_and_reuses_notes_across_instances() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let path = roots.project_knowledge.join("INDEX.md");
    fs::write(&path, "# Maintained by humans\n\n- [Guide](guide.md)\n").unwrap();
    fs::write(roots.project_knowledge.join("guide.md"), "Existing Python guide").unwrap();
    initialize(&roots).unwrap();
    assert!(read(&path, FILE_CAP).unwrap().starts_with("# Maintained by humans"));
    let result = write_note(&roots, "python", None);
    assert_eq!(result["entry"]["status"], "draft");
    let relative = result["entry"]["path"].as_str().unwrap();
    let text = read(&roots.project_knowledge.join(relative), FILE_CAP).unwrap();
    assert!(!text.contains("grant-secret"));
    assert!(text.contains("[redacted grant]"));
    let again = resolve(&f.0.join("state"), &f.0, None).unwrap();
    let hits = tool(again, "knowledge_search")
        .perform(json!({"scope":"project","query":"Python"}), &CancellationToken::new())
        .unwrap();
    assert!(hits["matches"].as_array().unwrap().iter().any(|v| v["path"] == "guide.md"));
    assert!(hits["matches"].as_array().unwrap().iter().any(|v| v["path"] == relative));
    assert!(!roots.project_skills.exists());
    assert!(!roots.global_skills.exists());
}

#[test]
fn observed_requires_current_run_success_and_revoke_preserves_content() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let writer = tool(roots.clone(), "knowledge_write");
    let result=writer.perform(json!({"scope":"global","id":"tool","title":"Tool installed","content":"Version verified","evidence_ids":["call-1"]}),&CancellationToken::new()).unwrap();
    assert_eq!(result["entry"]["status"], "observed");
    let hash = result["entry"]["sha256"].as_str().unwrap();
    let path = result["entry"]["path"].as_str().unwrap();
    let revoke = tool(roots.clone(), "knowledge_revoke")
        .perform(json!({"scope":"global","id":"tool","expected_hash":hash}), &CancellationToken::new())
        .unwrap();
    assert_eq!(revoke["entry"]["status"], "revoked");
    assert!(roots.global_knowledge.join(path).exists());
    let mut bad = writer;
    bad.evidence = Arc::new(|_| Ok(json!({"receipts":[{"is_error":true}]})));
    assert!(bad
        .perform(
            json!({"scope":"global","id":"failed","title":"bad","content":"claim","evidence_ids":["call-2"]}),
            &CancellationToken::new()
        )
        .is_err());
}

#[test]
fn conflict_damaged_manifest_and_cancel_leave_old_index_unchanged() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let result = write_note(&roots, "python", None);
    let indexpath = roots.project_knowledge.join("INDEX.md");
    let before = read(&indexpath, FILE_CAP).unwrap();
    let writer = tool(roots.clone(), "knowledge_write");
    let args = json!({"scope":"project","id":"python","title":"changed","content":"new"});
    assert!(writer.perform(args.clone(), &CancellationToken::new()).is_err());
    assert_eq!(read(&indexpath, FILE_CAP).unwrap(), before);
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(writer.perform(json!({"scope":"project","id":"new-note","title":"new","content":"new"}), &cancel).is_err());
    assert_eq!(read(&indexpath, FILE_CAP).unwrap(), before);
    let revised = write_note(&roots, "python", result["entry"]["sha256"].as_str());
    assert!(roots.project_knowledge.join(revised["entry"]["path"].as_str().unwrap()).exists());
    assert!(roots.project_knowledge.join(result["entry"]["path"].as_str().unwrap()).exists());
    fs::write(&indexpath, format!("{BEGIN}\ndamaged\n{END}")).unwrap();
    let damaged = fs::read(&indexpath).unwrap();
    assert!(writer
        .perform(json!({"scope":"project","id":"new-note","title":"new","content":"new"}), &CancellationToken::new())
        .is_err());
    assert_eq!(fs::read(indexpath).unwrap(), damaged);
}

#[test]
fn index_overflow_fails_before_content_publication() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let indexpath = roots.project_knowledge.join("INDEX.md");
    let before = "x".repeat(FILE_CAP - 16);
    fs::write(&indexpath, &before).unwrap();
    let writer = tool(roots.clone(), "knowledge_write");
    assert!(writer
        .perform(json!({"scope":"project","id":"new-note","title":"new","content":"new"}), &CancellationToken::new())
        .is_err());
    assert_eq!(read(&indexpath, FILE_CAP).unwrap(), before);
    assert!(!roots.project_knowledge.join("notes").exists());
}

#[test]
fn shared_lock_prevents_lost_updates_and_read_paths_are_bounded() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let lock = open_file(&roots.project_knowledge.join(".handwave-library.lock"), true, true).unwrap();
    lock.try_lock_exclusive().unwrap();
    let writer = tool(roots.clone(), "knowledge_write");
    assert!(writer
        .perform(json!({"scope":"project","id":"new-note","title":"new","content":"new"}), &CancellationToken::new())
        .is_err());
    drop(lock);
    write_note(&roots, "one", None);
    let reader = tool(roots.clone(), "knowledge_read");
    for path in ["../secret.md", "C:/secret.md", "/etc/passwd.md", "notes\\secret.md", ".hidden.md", "INDEX.txt"] {
        assert!(reader.perform(json!({"scope":"project","path":path}), &CancellationToken::new()).is_err(), "{path}");
    }
    fs::write(roots.project_knowledge.join("huge.md"), "x".repeat(FILE_CAP + 1)).unwrap();
    assert!(reader.perform(json!({"scope":"project","path":"huge.md"}), &CancellationToken::new()).is_err());
    assert!(reader.perform(json!({"scope":"private","path":"INDEX.md"}), &CancellationToken::new()).is_err());
}

#[test]
fn catalog_truncates_independently_and_search_reports_partial() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    fs::write(roots.global_knowledge.join("INDEX.md"), "汉".repeat(4000)).unwrap();
    fs::write(roots.project_knowledge.join("INDEX.md"), "- [missing](missing.md)\n- [escape](../outside.md)\n")
        .unwrap();
    let value = catalog(&roots).unwrap();
    assert_eq!(value["indexes"][0]["truncated"], true);
    assert!(value["indexes"][0]["text"].as_str().unwrap().len() <= 8192);
    let result = tool(roots, "knowledge_search")
        .perform(json!({"scope":"project","query":"anything"}), &CancellationToken::new())
        .unwrap();
    assert_eq!(result["partial"], true);
    assert_eq!(result["unreadable"], 1);
}

#[test]
fn revoked_notes_are_not_reused_or_rediscovered_through_index_metadata() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let note = write_note(&roots, "python", None);
    let path = note["entry"]["path"].as_str().unwrap();
    tool(roots.clone(), "knowledge_revoke")
        .perform(
            json!({"scope":"project","id":"python","expected_hash":note["entry"]["sha256"]}),
            &CancellationToken::new(),
        )
        .unwrap();
    assert!(tool(roots.clone(), "knowledge_read")
        .perform(json!({"scope":"project","path":path}), &CancellationToken::new())
        .unwrap_err()
        .to_string()
        .contains("revoked"));
    let search = tool(roots.clone(), "knowledge_search")
        .perform(json!({"scope":"project","query":"Python"}), &CancellationToken::new())
        .unwrap();
    assert!(search["matches"].as_array().unwrap().is_empty());
    assert!(roots.project_knowledge.join(path).exists());
}

#[test]
fn stale_writer_cannot_reactivate_revoked_id_but_new_observation_id_is_allowed() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let old = write_note(&roots, "python", None);
    let hash = old["entry"]["sha256"].as_str().unwrap();
    let revoke = tool(roots.clone(), "knowledge_revoke");
    let args = json!({"scope":"project","id":"python","expected_hash":hash});
    revoke.perform(args.clone(), &CancellationToken::new()).unwrap();
    // A repeated revoke is idempotent while the same immutable revision remains revoked.
    revoke.perform(args, &CancellationToken::new()).unwrap();
    let index = roots.project_knowledge.join("INDEX.md");
    let before = fs::read(&index).unwrap();
    let error = tool(roots.clone(), "knowledge_write")
        .perform(
            json!({"scope":"project","id":"python","title":"Stale writer","content":"Old run tries to reactivate","expected_hash":hash}),
            &CancellationToken::new(),
        )
        .unwrap_err();
    assert!(error.to_string().contains("cannot be reactivated"));
    assert_eq!(fs::read(index).unwrap(), before);
    let new = write_note(&roots, "python-rechecked", None);
    assert_eq!(new["entry"]["status"], "draft");
}

#[test]
fn superseded_or_unpublished_revisions_are_audit_only_even_when_human_index_links_them() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let old = write_note(&roots, "python", None);
    let path = old["entry"]["path"].as_str().unwrap();
    let current = write_note(&roots, "python", old["entry"]["sha256"].as_str());
    let index = roots.project_knowledge.join("INDEX.md");
    let original = fs::read_to_string(&index).unwrap();
    fs::write(index, format!("- [historical source]({path})\n{original}")).unwrap();
    let reader = tool(roots.clone(), "knowledge_read");
    assert!(reader
        .perform(json!({"scope":"project","path":path}), &CancellationToken::new())
        .unwrap_err()
        .to_string()
        .contains("superseded"));
    let search = tool(roots.clone(), "knowledge_search")
        .perform(json!({"scope":"project","query":"isolated Python interpreter"}), &CancellationToken::new())
        .unwrap();
    let hits = search["matches"].as_array().unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["path"], current["entry"]["path"]);
    assert_eq!(search["partial"], true);
    assert!(search["warnings"][0]["warning"].as_str().unwrap().contains("superseded"));
}

#[test]
fn altered_managed_body_is_rejected_with_partial_search_warning_and_human_notes_are_unverified() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let note = write_note(&roots, "python", None);
    let path = note["entry"]["path"].as_str().unwrap();
    fs::write(roots.project_knowledge.join(path), "tampered Python source").unwrap();
    let reader = tool(roots.clone(), "knowledge_read");
    assert!(reader
        .perform(json!({"scope":"project","path":path}), &CancellationToken::new())
        .unwrap_err()
        .to_string()
        .contains("integrity_mismatch"));
    let search = tool(roots.clone(), "knowledge_search")
        .perform(json!({"scope":"project","query":"Python"}), &CancellationToken::new())
        .unwrap();
    assert!(search["matches"].as_array().unwrap().is_empty());
    assert_eq!(search["partial"], true);
    assert!(search["warnings"][0]["warning"].as_str().unwrap().contains("integrity_mismatch"));
    fs::write(roots.project_knowledge.join("human.md"), "Human-maintained knowledge").unwrap();
    let human = reader.perform(json!({"scope":"project","path":"human.md"}), &CancellationToken::new()).unwrap();
    assert_eq!(human["status"], "unmanaged_unverified");
}

#[cfg(unix)]
#[test]
fn refuses_symbolic_links_and_hardlinks() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let outside = f.0.join("outside.md");
    fs::write(&outside, "secret").unwrap();
    symlink(&outside, roots.project_knowledge.join("link.md")).unwrap();
    fs::hard_link(&outside, roots.project_knowledge.join("hard.md")).unwrap();
    let reader = tool(roots.clone(), "knowledge_read");
    for path in ["link.md", "hard.md"] {
        assert!(reader.perform(json!({"scope":"project","path":path}), &CancellationToken::new()).is_err());
    }
    let linked_root = f.0.join("linked");
    symlink(&roots.project_knowledge, &linked_root).unwrap();
    assert!(check_path(&linked_root.join("INDEX.md")).is_err());
}

#[cfg(windows)]
#[test]
fn failed_index_replacement_preserves_previous_index_and_unreferenced_revision() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let index = roots.project_knowledge.join("INDEX.md");
    let before = fs::read(&index).unwrap();
    let original_permissions = fs::metadata(&index).unwrap().permissions();
    let mut readonly = original_permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&index, readonly).unwrap();
    let result = tool(roots.clone(), "knowledge_write").perform(
        json!({"scope":"project","id":"unpublished","title":"Note","content":"Validated technical observation"}),
        &CancellationToken::new(),
    );
    fs::set_permissions(&index, original_permissions).unwrap();
    assert!(result.unwrap_err().to_string().contains("old index preserved"));
    assert_eq!(fs::read(index).unwrap(), before);
    assert_eq!(fs::read_dir(roots.project_knowledge.join("notes")).unwrap().count(), 1);
    assert!(!fs::read_to_string(roots.project_knowledge.join("INDEX.md")).unwrap().contains("unpublished"));
}

#[test]
fn refuses_hardlinks() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let outside = f.0.join("outside.md");
    fs::write(&outside, "secret").unwrap();
    fs::hard_link(outside, roots.project_knowledge.join("hard.md")).unwrap();
    assert!(tool(roots, "knowledge_read")
        .perform(json!({"scope":"project","path":"hard.md"}), &CancellationToken::new())
        .is_err());
}

#[cfg(windows)]
#[test]
fn refuses_junction_traversal() {
    let f = Fixture::new();
    let roots = f.roots();
    initialize(&roots).unwrap();
    let link = roots.project_knowledge.join("linked");
    let target = f.0.join("outside");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("secret.md"), "private").unwrap();
    let status = std::process::Command::new("cmd")
        .args(["/d", "/c", "mklink", "/J"])
        // cmd builtins interpret embedded forward slashes as switches.
        .arg(link.to_string_lossy().replace('/', "\\"))
        .arg(target.to_string_lossy().replace('/', "\\"))
        .output()
        .unwrap();
    assert!(
        status.status.success(),
        "junction creation failed: stdout={}, stderr={}",
        String::from_utf8_lossy(&status.stdout),
        String::from_utf8_lossy(&status.stderr)
    );
    let result = tool(roots, "knowledge_read")
        .perform(json!({"scope":"project","path":"linked/secret.md"}), &CancellationToken::new());
    assert!(result.is_err());
    fs::remove_dir(link).unwrap();
}
