import SwiftUI

/// SwiftUI 7 页面（P4-03），与 docs/spec/client-contract.md 对齐；社区页 G1 按开关隐藏。
enum TuodaTab: String, CaseIterable, Identifiable {
    case home = "Home", summary = "Summary", decision = "Decision", deliver = "Deliver",
         status = "Status", community = "Community", account = "Account"
    var id: String { rawValue }
}

struct TuodaApp: View {
    @State private var tab: TuodaTab = .home
    let clipboard: ClipboardPort
    let communityEnabled: Bool

    var body: some View {
        TabView(selection: $tab) {
            Text("零录入：仅手动粘贴文字或选择照片，不读取聊天记录。")
                .tabItem { Text("Home") }.tag(TuodaTab.home)
            Text("6 字段核对；低于 0.85 把握请确认；编辑即置 conf=0。")
                .tabItem { Text("Summary") }.tag(TuodaTab.summary)
            VStack(alignment: .leading, spacing: 8) {
                let d = TuodaCore.decide(blocker: "走流程", overdueBucket: "8-30", tier: "mid")
                Text("建议：\(d["recommend_timing"] as? String ?? "") · tone_cap=\(d["tone_cap"] as? Int ?? 0)")
                Text("待校准的群体先验")
                Text(((d["evidence"] as? [String]) ?? []).joined(separator: "\n"))
            }
            .tabItem { Text("Decision") }.tag(TuodaTab.decision)
            Button("复制文案（唯一出口，绝不代发）") {
                clipboard.writeText("林老师好，方便确认一下流程进度吗？")
            }
            .tabItem { Text("Deliver") }.tag(TuodaTab.deliver)
            Text("5 段轨道与 BL1/BL2/BL3 断链补救；沉默不闭环。")
                .tabItem { Text("Status") }.tag(TuodaTab.status)
            if communityEnabled {
                Text("仅匿名范式与规则；投稿需 R1–R6 机检 + 双人复核。")
                    .tabItem { Text("Community") }.tag(TuodaTab.community)
            }
            Text("opt-in 开关 / 一键清除本机数据 / 注销账号 / 隐私政策")
                .tabItem { Text("Account") }.tag(TuodaTab.account)
        }
    }
}

@main
struct TuodaAppMain: App {
    var body: some Scene {
        WindowGroup {
            TuodaApp(clipboard: IOSClipboardPort(), communityEnabled: false)
        }
    }
}
