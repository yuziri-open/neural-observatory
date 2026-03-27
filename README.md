# 🧠 Neural Observatory

**Visualize what your AI agent knows, thinks, and struggles with.**

A glass-morphism dashboard that reads your [OpenClaw](https://github.com/openclaw/openclaw) workspace and renders it as a living, breathing brain map — memory timeline, pending proposals, cron heartbeat, knowledge graph, bottlenecks, and system vitals — all in one place.

![Neural Observatory](https://img.shields.io/badge/node-%3E%3D18-brightgreen) ![License](https://img.shields.io/badge/license-MIT-blue)

---

## ✨ Features

| Section | What it shows |
|---------|---------------|
| **Neural Overview** | Mind state (NEVER FORGET items), active brain proposals, session pulse, cron heartbeat, knowledge keywords |
| **What I Know** | Memory timeline with section previews, client knowledge base, skill registry, lessons learned |
| **Action Queue** | Pending brain proposals (approve/reject/comment), task queue, suggested next actions, recently implemented |
| **Bottlenecks** | Cron failures, queue failures, known issues (with resolve button), client health scores |
| **System Vitals** | Agent roster, uptime counter, disk usage per workspace folder |

### Interactive Features
- 🗳️ **Approve / Reject / Comment** on brain proposals directly from the UI
- 📝 **Quick Memo** — floating button to capture ideas instantly
- 💬 **Panel Feedback** — hover any panel to send feedback (routes to Discord if configured)
- ▶️ **Execute Actions** — send action commands to your agent via Discord webhook
- ✅ **Resolve Issues** — mark known issues as resolved

---

## 🚀 Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/iori-corp/neural-observatory.git
cd neural-observatory
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Edit `.env`:

```env
# Required: path to your OpenClaw workspace
WORKSPACE=/home/yourname/.openclaw/workspace

# Optional: Discord notifications
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
DISCORD_USER_ID=123456789
```

> **Auto-detection**: If `WORKSPACE` is not set, the app will try `~/.openclaw/workspace` and `~/.clawd/workspace` automatically.

### 3. Run

```bash
npm start
```

Open **http://localhost:3020** in your browser.

---

## 📁 Expected Workspace Structure

Neural Observatory reads from a standard OpenClaw workspace. Here's what it looks for:

```
your-workspace/
├── MEMORY.md              # Main memory file (🚨 NEVER FORGET section, Lessons Learned, etc.)
├── AGENTS.md              # Agent roster table
├── TOOLS.md               # Active skills section
├── brain/
│   └── entries.json       # Brain proposals (idea/note entries with approval status)
├── memory/
│   ├── 2024-01-15.md      # Daily memory files
│   └── 2024-01-16.md
├── knowledge/
│   └── tacit/
│       ├── preferences.md # User preferences (keyword extraction)
│       └── lessons.md     # Lessons learned (keyword extraction)
├── agents/
│   └── writer/
│       └── clients/       # Client directories (name, file count, size)
├── reports/
│   └── health-scores/     # JSON health score files
├── .queue/
│   ├── pending/           # Pending task queue (JSON files)
│   └── failed/            # Failed tasks
└── data/
    └── resolved-issues.json  # Auto-created by the UI
```

> **Don't have all these?** That's fine — the dashboard gracefully handles missing files/folders and shows empty states.

---

## ⚙️ Configuration

All configuration is via environment variables (or `.env` file):

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3020` | Server port |
| `WORKSPACE` | Auto-detect | Absolute path to OpenClaw workspace |
| `DISCORD_WEBHOOK_URL` | *(empty)* | Discord webhook for action/feedback notifications |
| `DISCORD_USER_ID` | *(empty)* | Discord user ID to mention in notifications |
| `BRAIN_ENTRIES_PATH` | `{WORKSPACE}/brain/entries.json` | Custom path to brain entries file |

---

## 🧠 Brain Entries Format

The `brain/entries.json` file is an array of entry objects:

```json
[
  {
    "id": "unique-id",
    "type": "idea",
    "approval": "pending",
    "content": "Your proposal or idea text here",
    "tags": ["improvement", "automation"],
    "createdAt": "2024-01-15T10:30:00.000Z"
  }
]
```

**Approval states**: `pending` → `approved` / `rejected` / `implemented`

---

## 🎨 Design

- **Glass Morphism** with frosted panels, animated orbs, and conic gradient borders
- **Light theme** with iOS-inspired accent colors
- **Responsive** — works on desktop and tablet
- **Zero JavaScript frameworks** — pure vanilla JS, no build step required
- **Fonts**: Sora (display), DM Sans (body), JetBrains Mono (data)

---

## 🤝 Contributing

PRs welcome! Some ideas:

- [ ] Dark mode toggle
- [ ] Real-time WebSocket updates
- [ ] Multi-language support (i18n)
- [ ] Plugin system for custom panels
- [ ] Export/import brain entries

---

## 📜 License

MIT — see [LICENSE](LICENSE)

---

<p align="center">
  Built with 🧠 for the <a href="https://github.com/openclaw/openclaw">OpenClaw</a> community
</p>
