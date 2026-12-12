//! Recall may use similarity. Counting independent successes needs the same
//! condition and action, including every qualifier, flag and argument.
//! Match whole expressions so a negation or version never silently disappears.
pub(crate) fn condition(text: &str) -> &str {
    let s = text.trim();
    match s {
        "升级失败" | "更新未成功" | "升级未成功" | "更新没有成功" | "升级没有成功" => {
            "更新失败"
        }
        "登录未成功" | "登陆失败" | "登录没有成功" => "登录失败",
        "网络断开" | "网络已断开" | "断网" => "网络中断",
        "磁盘已满" | "磁盘空间已满" => "磁盘满",
        _ => s,
    }
}

pub(crate) fn action(text: &str) -> &str {
    match text.trim() {
        "离线还原" => "离线恢复",
        "重新启动设备" => "重启设备",
        "重新设置密码" => "重置密码",
        s => s,
    }
}
