# TradeDesk plan: read this first

This folder is the single source of the plan. If something here disagrees with an older chat, a doc or a prompt, this folder wins.

## Order of work
1. Read `01_FINAL_PLAN.md`: the product, the flow, page by page, and the 3 deploys.
2. Run `prompts/DEPLOY_1_cases_are_real.md`. Stop and wait for review.
3. Deploy 1 passed live on 2 Jan (2fbff82). Deploy 2 passed live on 2 Jan (30eef6a).
4. Run `prompts/DEPLOY_3_connected_and_safe.md`, the last deploy. Stop and wait for review.

`prompts/PX_one_user_guided_cases.md` and `prompts/PY_live_review_fixes.md` hold the detail that the deploy prompts point to. Do not run them on their own.

## Files
| File | What it is |
|---|---|
| 01_FINAL_PLAN.md | Target flow, roles, case card, playbooks, page-by-page changes, connected flow, 3 deploys |
| 02_LIVE_REVIEW_2JAN.md | What was seen live on 2 Jan (commit 23e9b16), plus issues LR-01 to LR-30 |
| prompts/DEPLOY_1_cases_are_real.md | Deploy 1 (done, live 2fbff82) |
| prompts/DEPLOY_2_simple_for_one_user.md | Deploy 2 (done, live 30eef6a) |
| prompts/DEPLOY_3_connected_and_safe.md | Deploy 3, the last deploy |
| prompts/PX, PY | Detail referenced by the deploy prompts |
| reference/ | Older material: target flow summary, 216 vs 100 scenarios, the 103-issue list |
| templates/ | Forms for people: rule sign-off, owners and DoA, S21 LC entry, calibration, UAT, demo script, retest log, sample request, S21 decision record |
| ../../config/demo_scenarios.yaml | The 100 curated scenarios |

## Rules for every deploy
- Only one BTP app: `tradedesk`. Do not create another app.
- Build and test on localhost first: local Postgres + API + engine + web, with Playwright against localhost.
- Send the Playwright report, the screenshots and the commit SHA, then **wait for "deploy"**.
- Before deploying, tag the live commit (`demo-ok-<date>`). After deploying: check the `/health` commit, run Reset demo, and run Playwright against the live URL. If anything fails, roll back to the tag.
- Changing scenario data does not need a deploy: edit the YAML and run Reset demo.
- Add no new helper modules. Wire and fill what exists.
- If anything is unclear (rules, labels, roles), ask first. Do not decide alone.
- **Done** means a person can open the case on the live app and run the flow, and a Playwright test proves it. Unit tests alone do not count.
- The sidebar keeps all 7 pages. Changes happen inside the pages.
