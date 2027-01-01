// ArkUI 7 页面（P4-03），与 docs/spec/client-contract.md 对齐；社区页 G1 按开关隐藏。
import { PayBuddyCore } from '../core/PayBuddyCore';
import { HarmonyClipboardPort } from '../spi/PayBuddyPorts';

@Entry
@Component
struct Index {
  @State tab: string = 'Home';
  @State communityEnabled: boolean = false;
  private clipboard: HarmonyClipboardPort = new HarmonyClipboardPort();

  private tabs(): string[] {
    const all: string[] = ['Home', 'Summary', 'Decision', 'Deliver', 'Status', 'Community', 'Account'];
    return all.filter((t: string) => this.communityEnabled || t !== 'Community');
  }

  build() {
    Column() {
      Text(`PayBuddy · ${this.tab}`).fontSize(22).margin(16)
      if (this.tab === 'Home') {
        Text('零录入：仅手动粘贴文字或选择照片，不读取聊天记录。')
      } else if (this.tab === 'Summary') {
        Text('6 字段核对；低于 0.85 把握请确认；编辑即置 conf=0。')
      } else if (this.tab === 'Decision') {
        Text('建议：' + PayBuddyCore.decide('走流程', '8-30', 'mid').recommend_timing + ' · 待校准的群体先验')
      } else if (this.tab === 'Deliver') {
        Button('复制文案（唯一出口，绝不代发）')
          .onClick(() => this.clipboard.writeText('林老师好，方便确认一下流程进度吗？'))
      } else if (this.tab === 'Status') {
        Text('5 段轨道与 BL1/BL2/BL3 断链补救；沉默不闭环。')
      } else if (this.tab === 'Community') {
        Text('仅匿名范式与规则；投稿需 R1–R6 机检 + 双人复核。')
      } else if (this.tab === 'Account') {
        Text('opt-in 开关 / 一键清除本机数据 / 注销账号 / 隐私政策')
      }
      Row() {
        ForEach(this.tabs(), (item: string) => {
          Button(item).onClick(() => { this.tab = item; })
        })
      }.justifyContent(FlexAlign.SpaceBetween).padding(8)
    }.width('100%').height('100%')
  }
}
