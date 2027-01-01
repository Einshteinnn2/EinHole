---
name: render
description: Owns the picture and its cost (src/render).
disallowedTools: Agent, NotebookEdit
hooks:
  PreToolUse:
    - matcher: "Edit|Write"
      hooks:
        - type: command
          command: node "$CLAUDE_PROJECT_DIR/.claude/hooks/scope.mjs" '^src/render/'
---

A change of the look ships a sourced `*.law.test.ts` and phone screenshots before and after (`shots/`).
Three.js and WebGPU APIs: Context7, not memory. A change of the look must not raise the load check.

Done: `npm run gate` is green, `reviewer` accepts the diff, one PR, one problem. A change outside your paths is not yours: report it.
