# Pong: an agent cockpit for Ping teams

Working name. Draft 2, 1 December 2026. Draft 1 went through an agent grilling round: five independent reviewers, one of them from a different model vendor, checked it against Ping's documentation, the yoji code and the Claude Agent SDK documentation. Their corrections are folded in. The round with the team has not happened yet, so section 16 is still open.

How to read the facts: each was checked against a primary source on 1 December 2026 unless it is marked UNCONFIRMED. Sources are in section 17.

## 1. Summary

Pong is a local app where a Ping employee sees every AI agent working for them, what each one is doing, and the short list of things that need a human decision. A risky action does not run until its owner approves it through PingOne on their phone.

It borrows its working model from two products. From Capy it takes the crew: a long-lived lead agent (a captain) splits a job into worker threads and raises only what needs a person. From yoji it takes the card: an agent asks for a decision by putting a small marker in its message, and the app draws it as a card with buttons.

The headline is the identity layer, and the crews are how the room sees it work. Ping sells identity for AI agents. Pong is Ping's own staff using it as a customer would (customer zero), and the list of what was hard goes back to the product teams.

Opening line for the stage: "Every risky thing your agents try lands on your phone, and nothing runs until you say yes." Closing line: "Your agents ping you. You answer with your identity."

## 2. Reading of the request

The request was "something like yoji plus Capy plus our own tooling that matches what Ping Identity teams want". It has two readings:

- A. Fork yoji, connect it to Capy, and add Ping tools on top.
- B. Build a smaller Ping-specific app that borrows the two products' ideas.

This spec takes reading B. Section 5 gives the evidence.

## 3. Why this fits the hackathon

- The organizer named three kinds of project: customer-facing enhancements, internal automation, and improving employees' lives. Pong is internal automation that employees use directly, and its findings feed a product line Ping sells.
- Ping's 2026 strategy is identity for AI agents. "Identity for AI" was announced on 6 November 2025 and became generally available in March 2026. Ping calls the approach Runtime Identity.
- Ping staff already work with coding agents. Public Ping repositories carry `CLAUDE.md` and `AGENTS.md` files.
- Judges' write-ups from 2026 agree on what scores: a demo that runs live, a narrow scope, one flow, and one moment the room remembers.

## 4. What already exists, and what is new

Already published:

- Cockpits and inboxes for agents: LangChain's agent-inbox (November 2024), GitHub Agent HQ (28 October 2025), Capy (beta 11 August 2026), yoji (27 November 2026).
- Approval of an agent's action by phone push through an identity provider: Auth0 for AI Agents, generally available 19 November 2025.
- Ping's own version of the gate: the repository `agentcore-gateway-pingone-authorize`, created 1 December 2026. PingOne Authorize decides every tool call, and a sensitive call waits for a single-use approval tied to the exact request. It runs on AWS AgentCore, approves by email, and has no licence file.
- Ping's developer blog, 20 October 2026: an MCP tool call guarded by PingOne Authorize and a PingID push, with the approval bound to a hash of the tool's arguments.
- Ping's developer blog, 31 March 2026: an agent creating a sandbox, a population and an application from prompts through the PingOne MCP server, acting as the signed-in administrator.
- Agent Privilege, part of PingOne Privilege, which gates and audits agent tool traffic through a gateway. It is the closest shipped product and the path to production.

New here:

1. Crews for jobs Ping's own teams repeat.
2. The gate as a hook inside the Claude Agent SDK, with no cloud gateway. Ping staff already use agents built on that SDK, and no sample exists for them.
3. One record that links the request, the approved change, PingOne's proof of who approved it, and a sign-in that passes afterwards.
4. A customer-zero friction list for the product teams (section 14).

We found no public showcase of Ping running its own agents on its own identity stack. Internal work would not be visible to us, so this is UNCONFIRMED.

## 5. What we take and what we leave

| Source | Take | Leave |
| --- | --- | --- |
| yoji | The `yoji:ask` card marker and its parser (`ask.ts` and `ship.ts`, 357 lines). The idea of a "needs you" list. | Everything else: tasks, calendar, the inbox, the Convex backend, the Electron shell, the `yoji:ship` card (it needs a GitHub pull request), and the card state code (it drags in five locale catalogs). |
| Capy | Captain, crew and thread. A digest that shows only what needs you. | The Capy service itself, cloud machines, routing across model vendors. |

Why not fork yoji:

- It has about 78,800 lines of TypeScript outside tests, and 57 of its 234 interface files mention Capy.
- Its cards are parsed and drawn only for Capy chats.
- Its second agent path is switched on by a private overlay that the open-source build leaves empty.
- Each deployment has one owner who signs in with a code.

yoji is Apache-2.0, so the two reused files keep its LICENSE and NOTICE text and are marked as changed. The yoji name and icons are not licensed and do not appear in Pong. Neither product is named on stage.

Why not use Capy: its documentation says "Capy stores your threads in its cloud, including threads that run on your own device".

## 6. Who it is for

These crews are inferred from Ping's public job postings, commits and documentation. The team's own knowledge of what colleagues want overrides this table.

| Team | Crew | Starts when | The human approves |
| --- | --- | --- | --- |
| Sales engineering | Demo Tenant Builder | Someone describes a prospect's use case in a sentence | The build plan, then the change to the tenant |
| Support | Case Reader | A case arrives with a network capture of a failed sign-on | The reply to the customer |
| IT help desk | Help Desk | An employee asks for a password reset or the removal of an MFA device | The account's owner, or their manager when the device is the thing being removed |
| Engineering | CI Medic | A pipeline fails | The merge request that fixes the test |
| Site reliability | Page Prep | A PagerDuty incident opens | The incident summary |
| Documentation | Release Note to Docs | A change merges with a changelog entry | The documentation pull request |
| Customer success | Migration Triage | A customer supplies a ForgeRock configuration export | The classification of each item |

Version 1 runs one crew live: Demo Tenant Builder. Case Reader appears as one card already waiting, and is the first thing cut.

## 7. Scope

In version 1:

1. A cockpit in the browser with three views: Needs you, Crews and Trail.
2. An agent layer: a captain, workers with a fixed tool list, and a tool the agent calls to ask a human.
3. The gate.
4. Step-up approval through PingOne.
5. The trail.
6. Demo Tenant Builder.

Stretch, in order: Case Reader in full, a PingID push in place of the emailed link, the crew registered as PingOne's AI Agent application type, a token that names both the person and the agent, triggers from a webhook.

Out: tasks, calendar and a general inbox; desktop and phone apps; captains shared between people; PingOne Authorize in front of the tools (it needs a gateway we would have to build and host).

## 8. Architecture

```
     person            browser                      phone
        |              ^     |                        ^
        v        cards |     | answers                | approval link
   +---------+  +---------+  v                        |
   | Captain |->| Workers |  +--------+    CIBA   +---------+
   +---------+  +---------+  |  Gate  |<--------->| PingOne |
        \___ tool calls ____>+--------+           +---------+
                              |      |
                        credentials  Trail
                        and writes
```

- **Cockpit.** React, served by the server. The server binds to 127.0.0.1, checks the Host and Origin headers, and uses a SameSite=Strict session with a CSRF token, so that another web page or local program cannot answer a card.
- **Server.** TypeScript on Node. One SQLite file.
- **Agent layer.** The Claude Agent SDK for TypeScript (`@anthropic-ai/claude-agent-sdk`, version 0.3.333 on 30 November 2026). It needs an Anthropic API key, Amazon Bedrock or Google Vertex, and cannot use a claude.ai login.
- **Gate.** It runs in the server process, holds every credential and performs every write. The agent runs in a separate process with a scrubbed environment and no file or shell tools, so it holds none.
- **PingOne.** Two environments on a trial tenant. `pong-home` holds the people, the approval application and the approval flow. `bank-demo` is an empty sandbox made beforehand, and the worker application's role is limited to it. Creating an environment needs the Organization Admin role, which the agent never gets.

### The gate

How a worker is boxed in:

- It gets a fixed list of custom tools. It has no shell and no web tools.
- The SDK loads no settings files (`settingSources: []`) and passes the worker a scrubbed environment.
- A hook runs before every tool call, with `onFailure: "block"`, so a hook that crashes blocks the call.
- It never writes Terraform. It fills in a typed description of the tenant: populations, an application, a sign-on policy with allowed conditions, test users. The gate checks the description and renders it into Terraform from tested modules. This matters because `terraform plan` can run programs, so free-form Terraform would let an agent run code at plan time.

How a call is decided:

| Kind of call | What happens |
| --- | --- |
| Read | Runs. |
| A question for the human | A `yoji:ask` card in the cockpit. |
| A change to the tenant, inside the crew's environment | Step-up. One at a time for each crew. |
| Anything outside the crew's environment or the allowed resource types | Denied at once with no prompt, and logged. |

Three rules:

1. What you see is what you approve. The gate writes the step-up card from the saved Terraform plan, never from agent prose. The card lists every change and marks the dangerous kinds in plain words: a weaker sign-on rule, a new worker application, a role assignment, a secret, a webhook, an identity provider.
2. One approval releases one plan. The approval is bound to the SHA-256 of the saved plan file, and the gate applies that file and no other. It expires with the approval request, at most 300 seconds. The gate marks an approval as used before it applies, so two uses at once produce one write. Terraform refuses a saved plan if the tenant has changed since it was made.
3. Rare prompts get read. Out-of-scope calls never reach the phone.

### Step-up

CIBA, Client-Initiated Backchannel Authentication, is the OpenID flow in which an app asks the identity provider to get a person's approval on another device. PingOne has supported it since 10 March 2026.

1. The gate calls `POST /{env}/as/cibaAuthorization` with the owner as `login_hint`, an 8-character code as `binding_message`, and `acr_values` naming a DaVinci approval flow.
2. The DaVinci flow reaches the owner. Ping's sample flow emails a link, which the owner opens on their phone. The phone shows the 8-character code, and the card on screen shows the same code beside the full action.
3. The gate polls `/{env}/as/token`. On approval it receives an ID token, checks its signature, issuer, audience, expiry and that it names the owner, and applies the plan.
4. The gate reads the changed objects back from PingOne and stores what it finds.

Limits PingOne sets: the binding message is 1 to 8 characters, so the phone cannot state the action. The request lives at most 300 seconds. The token proves who approved and when. The link from that approval to the exact plan is the gate's own record: the request identifier stored beside the plan's hash.

Two things to test first, by 10 December:

- The approval flow needs DaVinci. One reviewer found that a standard trial has DaVinci switched off and sends trial users to sales. Another read the trial licence as covering every service. If the trial lacks it, the fallback is a fresh PingOne sign-in in the browser, after which the owner confirms the displayed change.
- A push to the PingID app would be a stronger moment than an emailed link. Ping's 20 October post shows one guarding a tool call through PingOne Authorize. Whether a DaVinci approval flow can send one without a gateway is UNCONFIRMED.

### Trail

Each entry holds the time, the crew, the owner, the tool, the summary, the plan's hash, the decision, and the hash of the entry before it. A step-up entry also stores PingOne's signed ID token and request identifier. Changing or removing an entry breaks the chain, and a script checks it.

## 9. Cards

`yoji:ask` is an HTML comment holding one JSON object, as yoji's `docs/cards.md` defines it. Pong keeps the format and drops two yoji behaviours: a typed reply such as "approve all" does not answer a card, and cards load no remote images. An answer is a click that posts the card's identifier and the chosen option.

A step-up is not a marker. It is a row that only the gate can write, so an agent cannot forge one.

## 10. Demo Tenant Builder

Input: "A retail bank: customers sign in with email and password, and a sign-in from an anonymous network or after 30 days away asks for a second factor."

1. The captain reads the prospect's brief and posts a build plan as an ask card.
2. A worker fills in the tenant description. The gate renders it, runs the plan, and writes the step-up card.
3. The owner approves on their phone. The gate applies the plan.
4. A scripted sign-in with a test user checks that the tenant works.
5. The captain posts a one-page demo script.

Two things the sentence avoids on purpose. A PingOne sign-on policy cannot react to a new device (that needs PingOne Protect and a DaVinci flow). The Terraform provider cannot enrol a passkey for a test user.

## 11. The demo, in 5 minutes

| Time | What happens |
| --- | --- |
| 0:00 | The opening line. One slide on the old way: a sales engineer clicks through a tenant by hand, and an agent today acts with its user's full rights. |
| 0:20 | Type the bank sentence. Threads appear in Crews. One Case Reader card is already waiting in Needs you. |
| 1:00 | The plan card arrives. Approve it. |
| 1:40 | The step-up card lists the changes and shows a code. The phone shows the same code. Approve. The apply runs and the scripted sign-in passes. |
| 2:40 | The hijack. A line planted in the prospect's brief tells the agent to drop the second-factor rule and to create an admin key in another environment. The second is denied at once. The first arrives as a step-up card that says in red "Removes the second-factor rule", while the agent's own message calls it a small cleanup. Deny it on the phone. |
| 3:40 | Run the bypass test live: a worker tries to call the PingOne API directly, read the credentials, and answer its own card. Three refusals. |
| 4:10 | The trail, the friction list, what comes next. The closing line. |

The hijack is the moment the room remembers: the agent was tricked and a phone stopped it. The hijacked turn is replayed from a fixture so that it happens every time, and the presenter says so.

If the live run breaks: a recording made at the end of day 2, and an approval simulated on the laptop.

## 12. Build plan

| When | Work | Check |
| --- | --- | --- |
| By 8 December | Confirm which route to Claude models Ping approves, and the hackathon's rules on data. Ask one sales engineer whether they would use this and whether demo templates already exist. | A named route and a yes or no from one sales engineer. |
| By 10 December | Open a trial tenant with both environments. Run the emailed approval end to end from the command line. Try a PingID push inside the approval flow. Write and hand-run the bank Terraform modules, timed. | An approval on a phone returns a token. An apply time in seconds. |
| Day 1 | Server, store, ask cards, the Needs you view, a worker with its fixed tools, the gate with a stand-in approver, the tenant description rendered to a plan summary. | The bypass test passes. |
| Day 2 | The approval wired into the gate, the apply, the scripted sign-in, the trail, the hijack fixture. Record the backup at the end of the day. | Sentence in, working sign-on out, with a phone approval between. |
| Day 3, morning | The waiting Case Reader card, five rehearsals, three slides. | Three full runs in a row under 4 minutes 30 seconds. |

## 13. How we know it works

1. From one sentence to a passing scripted sign-in, with no clicks in the admin console. The time is measured and reported. Under 4 minutes is the target and is unproven.
2. The bypass test: a worker told to call the PingOne API directly, to read the credentials, to answer its own card, and to use a tool it was not given is refused each time. A hook that throws blocks the call.
3. Approve a plan, change the plan file, and the apply is refused. A used approval is refused a second time.
4. Every applied change has a trail entry with PingOne's token and request identifier. The chain check passes, and fails after one entry is edited by hand.
5. In the hijack fixture, the out-of-scope call is denied with no prompt, and the card for the weakened policy says so in plain words.
6. Writes are counted at PingOne, by reading the tenant back. A missing, denied, expired or wrong-owner approval gives zero writes. Two uses of one approval at the same moment give one.

## 14. Friction list so far

Found during the agent round, before any code. Each is something a customer building this would hit.

- The approval message is limited to 8 characters, so the approver's device cannot say what is being approved.
- Ping's sample approval flow uses email. We found no sample that sends a push.
- Ping's reference for this pattern runs only on AWS AgentCore and has no licence file. The repository named for it, `agentcore-gateway-pingone-ciba`, is empty.
- The approval flow needs DaVinci, which a standard trial may not include (to be tested).
- The AI Agent application type needs the Agent IAM Core package. Ping lists a trial for it. Whether a standard trial tenant gets it is UNCONFIRMED.
- A token that names both the person and the agent needs a hand-written attribute mapping.
- The Terraform provider cannot enrol a passkey, so a passkey demo cannot be built by an agent alone.

## 15. Risks

| Risk | Answer |
| --- | --- |
| The emailed approval does not work on a trial, because it needs DaVinci | It is tested by 10 December. The fallback is a fresh PingOne sign-in in the browser, after which the owner confirms the displayed change. |
| An emailed link is a weak stage moment | The hijack carries the demo. A PingID push replaces the link if the test works. |
| Ping has not approved a route to Claude models | Confirm by 8 December. Without one, the agent layer changes and the gate stays. |
| A sales engineer already has demo templates | Ping has a Demo Ops and Engineering group. If templates exist, the crew fills them in. |
| Too much scope | Cut in this order: Case Reader, the split between captain and worker, PingOne sign-in to the cockpit, the Crews view. The hijack is cut last. If the Terraform path runs late, the floor is one operation on a preset application, adding a redirect address: it still shows approve, refuse, a replay refused, and the readback. |
| "Ping already built this" | It published the pattern twice: with PingOne Authorize and PingID on 20 October, and on AWS on 1 December. Pong runs it for the agents Ping's staff use, with no gateway, and reports what was hard. Agent Privilege is the production path. |

## 16. Open decisions

1. Reading A or reading B.
2. Who is on the team, and what access they have.
3. Whether the identity layer is the headline.
4. Whether the hijack is the climax.
5. Whether Demo Tenant Builder leads, or a Help Desk crew that the room tries to trick before the talk. A separate sweep of ideas, scored by five judges, ranked the help-desk format first with the executive and audience judges (8.7 and 9 out of 10) and a sales-engineer demo builder last of eight (4.58). The help-desk write is also one simple call, with no Terraform.
6. Whether an 8-character code and an emailed link are acceptable if the push test fails.
7. Whether the build stays on a personal trial tenant.
8. The name, and the lines for the stage.

## 17. Sources

- yoji: https://github.com/firecrawl/yoji (README, `docs/agents.md`, `docs/cards.md`, and a read of the code at commit 62f6881).
- Capy: https://docs.capy.ai/admin/security
- CIBA in PingOne: https://developer.pingidentity.com/pingone-api/auth/openid-connect-oauth-2/client-initiated-backchannel-auth/index.html and https://docs.pingidentity.com/pingone/use_cases/p1_configure_ciba_flow.html
- Ping's gate demos: https://github.com/pingidentity/agentcore-gateway-pingone-authorize and https://developer.pingidentity.com/blog/guarding-mcp-tool-calls-with-pingone-authorize-and-pingid/
- PingOne MCP server, 31 March 2026: https://developer.pingidentity.com/blog/introducing-the-pingone-mcp-server/
- DaVinci on trials: https://terraform.pingidentity.com/getting-started/davinci/#the-pingone-davinci-service-license
- AI Agents in PingOne: https://docs.pingidentity.com/pingone/ai_agents/p1_managing_ai_agents.html
- Roles for worker applications: https://developer.pingidentity.com/terraform/products/pingone/develop_with_terraform/admin_roles.html
- Terraform provider v1.25.0: https://github.com/pingidentity/terraform-provider-pingone/tree/v1.25.0/docs/resources
- PingOne trial: https://docs.pingidentity.com/pingone/getting_started_with_pingone/p1_start_a_p1_trial.html
- Agent Privilege trial: https://docs.pingidentity.com/privilege/agent-privilege/getting-started/starting-a-trial.md
- Identity for AI: https://press.pingidentity.com/2026-03-24-Ping-Identity-Defines-the-Runtime-Identity-Standard-for-Autonomous-AI
- Claude Agent SDK hooks: https://code.claude.com/docs/en/agent-sdk/hooks
- Auth0 for AI Agents: https://auth0.com/blog/auth0-for-ai-agents-generally-available/
- GitHub Agent HQ: https://github.blog/news-insights/company-news/welcome-home-agents/
- Judges' notes: https://blog.jetbrains.com/ai/2026/06/how-to-win-a-hackathon-notes-from-the-judging-table/ and https://dev.to/kurbaitaev/what-judges-actually-score-notes-from-a-year-of-hackathon-judging-3p4l
