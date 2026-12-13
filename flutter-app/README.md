# Rapider Task Manager (Flutter — iOS, Android, macOS Desktop & Web)

Responsive multi-platform Flutter client for the **Rapider Isolated Task Orchestrator** (`rapider-server`), targeting **iOS**, **Android**, **macOS Desktop**, and **Web**.

## Features
- **Adaptive Responsive Layout (`LayoutBuilder`)**:
  - **macOS Desktop, Duo Open Landscape & iPad (`>= 820px`)**: Split 2/3-pane layout with navigation rail, center queue/fleet list, and docked right Task Inspector pane (`LIVE FOLLOWING`).
  - **Tablet / Compact Split (`650px..819px`)**: Navigation rail + master view with modal Task Inspector sheet.
  - **Mobile Portrait (`< 650px`)**: Bottom `NavigationBar` (`Queue`, `History`, `Workers`, `Alerts`), `+ New Task` FAB, and full-screen Task Detail navigation.
- **Workspace-Scoped Task Creation & Queue Lifecycle**:
  - Defaults to **My Workspaces** (`PersonProject` memberships) with a 1-click toggle to **All Workspaces**.
  - Create tasks either **Queued Immediately** (with optional **Pin to Top #1**) or **Saved as Draft** (`Start` manually later).
  - Live actions: **Start**, **Start #1**, **Stop**, **Kill**, **Cancel**, **Re-queue #1**, and drag-and-drop queue reordering.
- **1-Minute `aiHistory` Progress & Stuck Detection**:
  - Dedicated **AI History (1m)** tab displaying minute-by-minute factual progress (`ACTIVE`, `IDLE`, `POSSIBLY STUCK` warning banner, tools invoked, and files touched), plus a live-upserted **AI Progress History (Live)** comment in **Overview & Comments**.
- **Artifacts & Private Logs**:
  - In-app preview of task deliverables (`.html`, `.md`, `.csv`, `.json`, images) via `/admin/task-orchestrator/tasks/{id}/deliverables/{fileId}/content`, plus Attempt selector (`Attempt #1..#N`) and `.log` / `.jsonl` / `.patch` / live tail viewers.
- **Worker Fleet & Alerts**:
  - Monitor online/draining/offline Mac & Linux workers, capability labels, and toggle per-worker **Drain** mode, plus view task outbox notifications.

## Running & Testing
```bash
cd rapider-task-worker/flutter-app
flutter pub get
flutter analyze
flutter test

# Native desktop & mobile targets (uses env/default.env.json -> https://dev.api.rappider.com by default)
flutter run -d macos --dart-define-from-file=env/default.env.json
flutter run -d ios --dart-define-from-file=env/default.env.json
flutter run -d android --dart-define-from-file=env/default.env.json

# Web build, local proxy server, and Playwright Duo Open Landscape E2E
cd ..
npm run flutter:build:web
npm run flutter:web
npm run test:flutter:web
```

> **Environment & Settings Configuration:**
> - The login screen does **not** prompt for Server URL; it resolves from the saved in-app **Server URL Setting** (under **Alerts & Settings**), then `RAPIDER_SERVER_URL` / `RAPIDER_API_URL` (`--dart-define-from-file=env/default.env.json` or OS env), defaulting to `https://dev.api.rappider.com`.
> - **Platform Permissions & Networking:**
> - **macOS**: `macos/Runner/DebugProfile.entitlements` and `Release.entitlements` include `com.apple.security.network.client`, and `Info.plist` enables `NSAllowsLocalNetworking`.
> - **iOS**: `ios/Runner/Info.plist` enables `NSAllowsLocalNetworking` for local/LAN `rapider-server` access.
> - **Android**: `android/app/src/main/AndroidManifest.xml` grants `android.permission.INTERNET` and `android:usesCleartextTraffic="true"`.
> - **Web**: `web-server.js` serves `build/web` and proxies `/api/*` to `rapider-server` cleanly.
