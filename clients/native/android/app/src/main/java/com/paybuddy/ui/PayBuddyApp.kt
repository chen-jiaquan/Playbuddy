package com.paybuddy.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.paybuddy.core.PayBuddyCore
import com.paybuddy.spi.ClipboardPort

/** 7 页面（P4-03）：与 docs/spec/client-contract.md 对齐；社区页 G1 按开关隐藏。 */
private val TABS = listOf("Home", "Summary", "Decision", "Deliver", "Status", "Community", "Account")

@Composable
fun PayBuddyApp(clipboard: ClipboardPort, communityEnabled: Boolean = false) {
    var tab by remember { mutableStateOf("Home") }
    val items = TABS.filter { it != "Community" || communityEnabled }
    Scaffold(
        bottomBar = {
            NavigationBar {
                items.forEach { item ->
                    NavigationBarItem(
                        selected = tab == item,
                        onClick = { tab = item },
                        icon = {},
                        label = { Text(item) }
                    )
                }
            }
        }
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).padding(16.dp)) {
            Text("PayBuddy · $tab")
            when (tab) {
                "Home" -> Text("零录入：仅手动粘贴文字或选择截图，不读取聊天记录。")
                "Summary" -> Text("6 字段核对；低于 0.85 把握请确认；编辑即置 conf=0。")
                "Decision" -> {
                    val d = PayBuddyCore.decide("走流程", "8-30", "mid")
                    Text("建议：${d["recommend_timing"]} · tone_cap=${d["tone_cap"]} · 待校准的群体先验")
                    Text(d["evidence"].toString())
                }
                "Deliver" -> Button(onClick = { clipboard.writeText("林老师好，方便确认一下流程进度吗？") }) {
                    Text("复制文案（唯一出口，绝不代发）")
                }
                "Status" -> Text("5 段轨道与 BL1/BL2/BL3 断链补救；沉默不闭环。")
                "Community" -> Text("仅匿名范式与规则；投稿需 R1–R6 机检 + 双人复核。")
                "Account" -> Text("opt-in 开关 / 一键清除本机数据 / 注销账号 / 隐私政策")
            }
        }
    }
}
