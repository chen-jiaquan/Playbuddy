import SwiftUI

/// SwiftUI 7 页面（P4-03），与 docs/spec/client-contract.md 对齐；社区页 G1 按开关隐藏。
enum PayBuddyTab: String, CaseIterable, Identifiable {
    case home = "Home", summary = "Summary", decision = "Decision", deliver = "Deliver",
         status = "Status", community = "Community", account = "Account"
    var id: String { rawValue }
}

struct PayBuddyApp: View {
    @State private var tab: PayBuddyTab = .home
    let clipboard: ClipboardPort
    let communityEnabled: Bool

    var body: some View {
        TabView(selection: $tab) {
            Text("零录入：仅手动粘贴文字或选择照片，不读取聊天记录。")
                .tabItem { Text("Home") }.tag(PayBuddyTab.home)
            Text("6 字段核对；低于 0.85 把握请确认；编辑即置 conf=0。")
                .tabItem { Text("Summary") }.tag(PayBuddyTab.summary)
            VStack(alignment: .leading, spacing: 8) {
                let d = PayBuddyCore.decide(blocker: "走流程", overdueBucket: "8-30", tier: "mid")
                Text("建议：\(d["recommend_timing"] as? String ?? "") · tone_cap=\(d["tone_cap"] as? Int ?? 0)")
                Text("待校准的群体先验")
                Text(((d["evidence"] as? [String]) ?? []).joined(separator: "\n"))
            }
            .tabItem { Text("Decision") }.tag(PayBuddyTab.decision)
            Button("复制文案（唯一出口，绝不代发）") {
                clipboard.writeText("林老师好，方便确认一下流程进度吗？")
            }
            .tabItem { Text("Deliver") }.tag(PayBuddyTab.deliver)
            Text("5 段轨道与 BL1/BL2/BL3 断链补救；沉默不闭环。")
                .tabItem { Text("Status") }.tag(PayBuddyTab.status)
            if communityEnabled {
                Text("仅匿名范式与规则；投稿需 R1–R6 机检 + 双人复核。")
                    .tabItem { Text("Community") }.tag(PayBuddyTab.community)
            }
            Text("opt-in 开关 / 一键清除本机数据 / 注销账号 / 隐私政策")
                .tabItem { Text("Account") }.tag(PayBuddyTab.account)
        }
    }
}

@main
struct PayBuddyAppMain: App {
    var body: some Scene {
        WindowGroup {
            PayBuddyApp(clipboard: IOSClipboardPort(), communityEnabled: false)
        }
    }
}
