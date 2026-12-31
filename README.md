# PayBuddy「收款对话」

> 不是催款工具，是关系感知的决策层。成功定义：到账 × 关系保全。

当前仓库包含架构设计、交互原型与部署骨架；应用代码尚未实现，演进路线见 `docs/architecture.md` 第 9 章。

| 目录 | 内容 |
| --- | --- |
| `docs/architecture.md` | 系统架构设计（三域数据边界、决策引擎、服务端与 Web 管理后台、Docker 部署、ADR） |
| `docs/index.html` | Web 交互原型（8 步用户流程 + 独立 Web 管理后台示意） |
| `docs/miniprogram/` | 微信小程序静态原型 |
| `docs/spec/` | 三域数据结构 `schema.sql`、字段映射与红线机检 `field-mapping.json` |
| `deploy/` | Docker Compose、Nginx、数据库初始化与可观测性配置参考 |

## 本地预览原型

```bash
cd docs
python -m http.server 8000
# 浏览器打开 http://localhost:8000/index.html
```

## 部署配置参考

```bash
cd deploy
cp .env.example .env   # 填入真实密钥；.env 已被 .gitignore 忽略
docker compose config --quiet
```

三条红线：零录入 · 可解释 · 不代发。
