# Feature Specification: Agent Conversations — Talk Directly to Any Agent Call of a Run

**Feature Branch**: `024-run-session-continuation`

**Created**: 2026-12-07

**Status**: Clarified (ready for planning)

**Input**: User description (Persian, summarized faithfully): "Specify 'continue agent session from the Run page' for Agent Studio. After a Run ends, the user can prompt the same agent session that did the work, directly, and see the reply in Studio. On the Run detail page, offer 'Continue session' for agent executions that have a continuable session. When the Run has several agents, the user picks the execution; the default, when determinable, is the agent that produced the final output. For parallel branches or repeated executions, show agent name, node name and execution turn so the right session can be identified. The new prompt goes to the same real provider session so the agent keeps the context, decisions and outputs of its earlier work. Every message, reply, execution status, error and output is recorded in a history linked to the original Run. A continuation runs as an independent turn; the original Run's result and history stay intact for reference and audit. Acceptance example: in run `run-mxd2nf6o-nclhsw` (org `pga`) the writer agent produced a user guide and a technical document about scenario violations; the user selects the writer's session and asks it to place those documents into the existing, relevant pages of `pishgaman-docs` and report the updated file paths. The agent must be able to refer to its own earlier output and, if it has authorized access to the destination, do the work. If that older Run has no recoverable session, use it to test the no-session behavior and verify the success path with a public, reproducible fixture. Rules: review the existing AgentSessionState, sessionMode and resumeSession capabilities and reuse the existing path; if the provider does not support resume or the previous session is unavailable, show the reason, and start a fresh session seeded with Run context only through a separate option chosen explicitly by the user; the server checks the user's access to the Run, permission to continue sessions, and current workspace, tool, credential and human-approval policies, and continuation runs only within current access; messages for each session are processed in order and a duplicate submission must not cause a second execution or duplicate side effect; after a refresh or Studio restart, turn history remains visible and, if the provider session still exists, continuation is still possible. Acceptance scenarios cover real continuation, choosing the right session in a multi-agent Run, an old or expired session, an unauthorized user, duplicate submission, and a destination outside the allowed workspace. PGA and pishgaman-docs are only acceptance examples; the capability must be generic across workflows, organizations and configurable destinations."

## Clarifications

### Session 2026-12-07

- Q: Who may continue an agent session started in someone else's Run? → A: Only the Run's initiator, plus organization admins and owners (each still needs current run-execution permission).
- Q: Which agent executions get a continuable session? → A: **Every agent call creates a conversation.** The workflow's prompt to the agent is the conversation's first message and the agent's reply is the first answer. The user can then keep chatting with that agent in that conversation, message after message. Example: agent1 is called and answers, the workflow moves on, agent2 says it finished, and the Run completes. agent2 did not put its outputs on the desktop as expected, so the user opens agent2's conversation (the last one, started after agent1 finished) and tells it to put the results on the desktop. The user needs the same control over agent1's conversation. Users command agents directly, **without the workflow's input validation**, and can correct agents **while a workflow is still running** as well as after the Run is done.
- Q: How do API-backed agents (no provider-side session) behave? → A: They are continuable through their recorded conversation history, labeled as "Studio-managed history".

---

## Architectural Context & Feature Boundary

### Current Gap

Every time a workflow calls an agent, the agent has a conversation: it receives a prompt and answers it. Studio shows the result of that call in the Run, but the conversation itself is closed to the user. When an agent misunderstands its task, writes output to the wrong place, or stops short, the user has two poor choices. They can start a whole new Run, where a new agent has none of the earlier context. Or they can leave Studio and use the provider's tool by hand, if they can find the session at all. Studio can already continue an agent's session *inside* a Run (across loop iterations, shared steps and human clarifications), but only when the workflow tells it to. It never lets a person talk to that agent directly.

### Scope of This Feature

1. **Every agent call is a conversation.** Each time a workflow calls an agent, Studio records a conversation for that call. Its first message is the prompt the workflow sent and its first answer is the agent's reply. When the workflow deliberately reuses one session across calls (a looping step, or a session shared between steps), those calls are consecutive exchanges in the same conversation.
2. **The Run page lists the conversations** of the Run, identifies each one (agent, step, turn, branch/item), shows whether it can still be continued and, if not, why.
3. **Users talk to agents directly.** An authorized user opens a conversation and sends messages; the agent answers within the same provider session (or, for API-backed agents, with the same recorded history). The user can keep going, message after message.
4. **Direct commands bypass workflow data validation, never security.** A user's message is not checked against the workflow's input/output schemas or step contracts. Run access, continuation permission, workspace boundaries, tool allowlists, credential policy and human-approval policy are still enforced on the server for every message, as they are configured *now*.
5. **Works during and after a Run.** Users can correct an agent while the workflow is still running (for example, an agent whose step already finished, or one that is still working; the message waits for its current call to end) and after the Run has completed, failed or been cancelled.
6. **The original Run stays intact.** User messages and their outcomes never change the Run's status, result, output, routing or recorded history. They live in the conversation history linked to the Run.
7. **One message at a time per conversation, never duplicated.** Messages to a conversation, whether from the workflow or from users, are handled strictly in order. Submitting the same message twice never causes a second execution or side effect.
8. **Durable.** Conversations survive page refreshes and Studio restarts. A conversation the provider still holds can be continued after a restart.
9. **Explicit fallback.** When a conversation can no longer be continued, the user may explicitly start a *new* conversation with that agent, seeded with the Run's context. It is a separate, clearly labeled action.

### Out of Scope

- Injecting a message into an agent call that is in progress. The message waits until that call ends.
- Feeding a user conversation's output back into the workflow's data, routing or result. A user's message does affect later workflow calls that deliberately reuse the same session, because the agent then remembers the exchange.
- Pausing, rewinding or re-routing the workflow from a conversation. Existing Run controls (cancel, retry, approvals, clarifications) stay as they are.
- Merging or branching conversations, handing a conversation to a different agent, or switching provider/model inside a conversation.
- Recovering provider sessions that the provider itself has deleted.
- Organization-specific integrations for the acceptance example (PGA, pishgaman-docs). Destinations are whatever the workspace already allows.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Correct an Agent After the Run Is Done (Priority: P1)

A workflow called agent1, then agent2, and completed. agent2 said it had finished, but it did not save its outputs where the user expected (for example, the desktop). The user opens the Run, opens agent2's conversation (preselected because it produced the final output) and sees the workflow's prompt and agent2's reply as the first exchange. The user writes "put the results on the desktop". The message goes to agent2's own session, so agent2 knows what it produced and acts on it. The user sees the reply, any tool activity and the final status, and can send further messages.

**Why this priority**: This is the core value: fixing or extending an agent's work directly, with its full context, without rerunning the workflow or leaving Studio.

**Independent Test**: Using the reproducible two-agent fixture workflow (agent1 → agent2 on a resume-capable stand-in provider; agent2 writes a uniquely tagged artifact), complete a Run. Open agent2's conversation, send "repeat the tag you generated and write it to `<allowed path>`". Confirm that the reply contains the tag, the file exists at the allowed path, the exchange is in agent2's conversation history, and the Run is unchanged.

**Acceptance Scenarios**:

1. **Given** a completed Run, **When** the user opens the Run page, **Then** a conversation is listed for every agent call, and the one that produced the final output is preselected.
2. **Given** the user opens a conversation, **When** it loads, **Then** the first message shown is the prompt the workflow sent to that agent call and the first answer is the agent's reply. Both are masked and bounded like Run history.
3. **Given** the user sends a message to a continuable conversation, **When** it runs, **Then** it reaches the same provider session as the original call, and the reply shows the agent kept its earlier context (it can refer to its own output without being given it).
4. **Given** the message asks for something the workflow's step contract would reject (for example, free-form output instead of the step's required structure), **When** it runs, **Then** no workflow schema or contract validation is applied to the message or the reply.
5. **Given** any number of exchanges in a conversation, **When** the user views the Run, **Then** the Run's status, result, output and event history are identical to their state before the exchanges.
6. **Given** the acceptance-example request asks the agent to place documents into a destination the workspace authorizes, **When** it runs with authorized access, **Then** the agent performs the update and reports the changed file paths, and those paths are recorded in the exchange.

---

### User Story 2 - Correct an Agent While the Workflow Is Running (Priority: P1)

A workflow is still running: agent1 finished its step and agent2 is now working. The user notices agent1 made a mistake and opens agent1's conversation to tell it to fix the mistake. agent1 handles the message while the workflow continues. The user also sends a message to agent2. Because agent2's current call is still running, the message is shown as waiting and is handled as soon as that call ends.

**Why this priority**: The user explicitly needs to steer agents mid-run, not only after completion. Waiting for the Run to end wastes time and lets errors spread.

**Independent Test**: Start the fixture workflow with a deliberately slow agent2. While agent2 is running, message agent1 and confirm it answers in its own conversation while agent2 keeps running. Message agent2 and confirm the message shows as waiting, then runs after agent2's workflow call ends. Confirm the Run's final status and output come only from the workflow.

**Acceptance Scenarios**:

1. **Given** a running Run where agent1's call has finished, **When** the user messages agent1's conversation, **Then** the message is handled right away in agent1's session and the workflow keeps running.
2. **Given** a running Run where agent2's call is in progress, **When** the user messages agent2's conversation, **Then** the message is shown as waiting and is handled only after that call ends.
3. **Given** a step whose session the workflow reuses on later calls (a looping step or shared session), **When** a user message to that conversation is being handled and the workflow calls the agent again, **Then** the workflow's call waits until the user's message is done, and the agent's next workflow call remembers the user's correction.
4. **Given** a user's message produced output during the Run, **When** the Run finishes, **Then** the Run's result, routing and data passed between steps are exactly what the workflow produced; the user's exchange appears only in the conversation history.
5. **Given** a Run waiting for a human decision, **When** the user messages any finished agent call's conversation, **Then** the message is handled normally and the pending decision is unaffected.

---

### User Story 3 - Find the Right Conversation in a Multi-Agent Run (Priority: P1)

A Run used several agents, including parallel branches, a step that ran several times in a loop, and a fan-out that ran one agent call per item. The user opens the conversation list and sees each conversation separately. Each entry shows the agent name, the step name, which turn it was (loop iteration, retry attempt, branch or fan-out item), the provider, when it last had activity, whether it is continuable, and whether a call is in progress.

**Why this priority**: Messaging the wrong agent call gives wrong results and possibly wrong side effects. Clear identification is a precondition for using the feature safely.

**Independent Test**: Run the fixture's multi-agent variant (two parallel agents, one looped agent with a reused session, one stateless looped agent, a fan-out of two). Confirm that the list shows one conversation per stateless call, one per reused session, and one per fan-out item, all with distinguishing labels. Message each one and confirm that each reply contains only its own tag.

**Acceptance Scenarios**:

1. **Given** a Run with more than one agent call, **When** the user opens the conversation list, **Then** each conversation shows agent name, step name, turn (iteration / attempt / branch / item / subgraph path), provider, last activity, availability and in-progress state.
2. **Given** two calls of the same agent in parallel branches, **When** the user messages one, **Then** only that branch's conversation receives it.
3. **Given** a looping step that reuses one session across iterations, **When** the list is shown, **Then** that session appears as one conversation containing each iteration's exchange in order, labeled with its latest iteration.
4. **Given** a looping step that does *not* reuse sessions, **When** the list is shown, **Then** each iteration appears as its own conversation, labeled with its iteration.
5. **Given** the Run's final output cannot be traced to exactly one conversation, **When** the list opens, **Then** nothing is preselected.

---

### User Story 4 - Understand Why a Conversation Can't Continue, and Start a Fresh One (Priority: P2)

A user opens an older Run created before this feature, or a conversation whose provider session is gone. The Run page explains, per conversation and in plain language, why it cannot continue: no conversation was recorded, the provider no longer holds the session, the agent's provider has changed, the agent was deleted, or the retention period has passed. A separate, clearly labeled option lets the user start a *new* conversation with the same agent, seeded with the Run's context. Studio states plainly that it is new.

**Why this priority**: Older Runs (including the acceptance-example Run) may have nothing to continue. Users need an honest explanation and an explicit fallback, never a silent substitute.

**Independent Test**: Open the acceptance-example Run (`run-mxd2nf6o-nclhsw`) or an equivalent legacy fixture Run. Confirm the reason is shown, the original conversation cannot receive messages, and "Start new conversation with Run context" is a separate action that requires confirmation.

**Acceptance Scenarios**:

1. **Given** a Run whose agent calls were recorded before this feature existed, **When** the user opens the Run page, **Then** each call shows "No conversation was recorded for this agent call", and messaging is unavailable.
2. **Given** a recorded conversation whose provider session is found to be missing when a message starts, **When** that happens, **Then** the message ends with a "conversation no longer available" outcome, nothing runs in a substitute session, and the conversation is marked unavailable.
3. **Given** an unavailable conversation whose agent still exists, **When** the user chooses "Start new conversation with Run context" and confirms, **Then** a new conversation with that agent starts, seeded with the Run's input, that call's prompt and output, and the Run's final output (within size limits), and it is labeled as new wherever it appears.
4. **Given** the user has not chosen the fresh option, **When** any message fails because a conversation is unavailable, **Then** Studio never creates a new conversation automatically.

---

### User Story 5 - Only Authorized Users, Only Within Current Policy (Priority: P1)

The server checks every message: is the user the Run's initiator, an organization admin or an owner, and do they currently hold run-execution permission? The agent's tools, credentials, workspace boundaries and human-approval rules apply *as configured now*. If an action needs approval, the exchange waits for an approval decision on the Run page. If the agent tries to write outside the workspace's allowed destinations, the attempt is blocked and reported.

**Why this priority**: Direct commands skip workflow validation and can take real actions long after (or during) a Run. Server-side access and policy checks are the only safeguard.

**Independent Test**: With the fixture workflow, (a) message as a member who is not the initiator and confirm refusal; (b) message as the initiator after being demoted to viewer and confirm refusal; (c) message as an admin and confirm success; (d) revoke a tool between the Run and the message and confirm it is unavailable; (e) ask the agent to write outside the allowed workspace and confirm the write is blocked; (f) ask for an approval-gated action and confirm the exchange waits.

**Acceptance Scenarios**:

1. **Given** a user who cannot read the Run, **When** they try to list or message its conversations, **Then** the server refuses without revealing whether the Run or conversation exists.
2. **Given** an organization member who can read the Run but is neither its initiator nor an admin/owner, **When** they open the Run page, **Then** they may read the conversations (subject to existing Run visibility) but cannot send messages; direct server requests are refused.
3. **Given** the Run's initiator no longer holds run-execution permission (for example, demoted to viewer) or their membership is revoked, **When** they send a message, **Then** it is refused with an access reason.
4. **Given** a tool, credential or destination allowed during the Run but revoked since, **When** a message is handled, **Then** the revoked capability is unavailable, and any attempt to use it is denied and recorded in the exchange.
5. **Given** the agent attempts to act outside the workspace's currently allowed destinations, **When** the attempt happens, **Then** it is blocked before taking effect and recorded with the reason.
6. **Given** an action requires human approval under current policy, **When** the exchange reaches it, **Then** the exchange shows "waiting for approval", the approval appears on the Run page, and the action happens only after approval.

---

### User Story 6 - Ordered, Duplicate-Safe, Restart-Proof Conversations (Priority: P2)

A user double-clicks send on a slow connection, sends a second message before the first reply arrives, refreshes mid-reply, or Studio restarts. The duplicate does not start a second execution. The second message waits for the first. After a refresh or restart, the whole conversation is still there and can be continued if the provider still holds the session.

**Why this priority**: Without ordering and duplicate protection, messages could run in parallel against one session or repeat side effects such as file writes.

**Independent Test**: With the fixture, submit one message twice with the same submission identity and confirm one exchange exists and the side-effect counter went up once. Send three messages quickly and confirm they ran in order. Restart Studio mid-exchange and confirm the history is intact, the interrupted exchange is marked interrupted, and a new message continues the same session.

**Acceptance Scenarios**:

1. **Given** the same message is submitted twice with the same submission identity (double click, network retry, two tabs), **When** both arrive, **Then** exactly one exchange exists, both requests receive it, and its side effects happen once.
2. **Given** an exchange is in progress, **When** another message is sent to that conversation, **Then** it is queued and runs only after the current exchange (or workflow call) reaches a final state, in submission order.
3. **Given** the conversation's queue is full, **When** another message is submitted, **Then** it is refused with a "too many pending messages" reason.
4. **Given** the user refreshes or reopens the Run page, **When** it loads, **Then** every conversation's full history (workflow exchanges and user exchanges) is shown in order with statuses, errors and outputs.
5. **Given** Studio restarts while a user exchange is running, **When** Studio is back, **Then** that exchange is shown as interrupted and is *not* re-run automatically. Queued messages that had not started run in order, and the conversation can still continue if the provider still holds it.
6. **Given** a queued or running user exchange, **When** the user cancels it, **Then** it stops (or never starts), is recorded as cancelled, and later queued messages continue.

---

### Edge Cases

- **Agent call that failed before the provider created a session**: The conversation shows the workflow's prompt and the failure, and is marked "no session was created". Only the fresh option applies.
- **Failed or cancelled Runs**: Conversations recorded before the failure or cancellation remain continuable.
- **Cancelling the Run**: Cancels workflow calls only. Queued and running user exchanges continue unless the user cancels them individually; the user is told this when cancelling a Run that has active user exchanges.
- **Session reference changes**: If the provider hands back a new session reference after an exchange, the next exchange uses the latest one, and the history keeps the full chain.
- **Agent edited or deleted since the Run**: Messages use the agent's *current* tools and policies. If the agent was deleted or its provider changed, the conversation is not continuable and the reason says so.
- **Provider session busy or locked elsewhere**: The exchange fails with a clear reason and is not retried automatically.
- **Concurrent workspace changes**: A user exchange and a running workflow step may act on the same workspace at the same time; Studio does not lock files between them. The conversation view warns when a Run is still active.
- **Very large prompts or replies**: Messages above the size limit are refused before sending. Oversized replies are stored up to the limit with a visible truncation notice. Very large first prompts from the workflow are stored bounded.
- **Secrets**: Credential-looking values are masked in stored conversations and audit, matching Run history handling.
- **Worker that held the session is gone**: Reported as "conversation no longer available", not as a provider error.
- **Retention expired**: Conversations past the retention window are readable but not continuable, and the reason names the retention policy.
- **Several authorized users on one conversation**: Their messages share one ordered queue, and each exchange records who sent it.
- **Fresh conversation already exists**: The user continues it by default. Creating another needs another explicit confirmation.

## Requirements *(mandatory)*

### Functional Requirements

**Conversation capture**

- **FR-001**: The system MUST record a conversation for every agent call in a Run, for all providers and session modes. Calls that the workflow deliberately runs in one reused session (looping step or shared session) MUST be recorded as consecutive exchanges in the same conversation; every other call MUST start its own conversation.
- **FR-002**: Each workflow exchange MUST record the prompt the workflow sent (masked and bounded), the agent's reply, status, errors, tool activity and timing, and the provider session reference needed to continue.
- **FR-003**: For providers that can resume sessions, the system MUST keep each call's provider session resumable even when the workflow does not reuse it. This MUST NOT change how the workflow itself behaves: in-Run session reuse, prompts and step outputs stay as they are today.
- **FR-004**: For API-backed agents, the conversation MUST be continued from its recorded history and labeled "Studio-managed history".

**Discovery and identification**

- **FR-005**: The Run detail page MUST list the Run's conversations whenever at least one agent call has started, in every Run state (queued, running, waiting for human, completed, failed, cancelled).
- **FR-006**: Each conversation entry MUST show agent name, step name, turn (loop iteration, retry attempt, parallel branch, fan-out item, subgraph path as applicable), provider, origin (workflow / fresh with Run context), last activity, in-progress state, and availability with a plain-language reason when unavailable.
- **FR-007**: The system MUST preselect the conversation that produced the Run's final output when it can be traced to exactly one conversation; otherwise nothing is preselected.
- **FR-008**: Availability MUST be one of: continuable; call in progress (messages queue); no conversation recorded; no session was created; conversation no longer available; agent deleted; agent provider changed; retention expired; not permitted. Each MUST have its own user-facing explanation.

**Direct messages**

- **FR-009**: Authorized users MUST be able to send text messages to a conversation. Each message MUST be delivered to the conversation's latest provider session (or recorded history for API agents) and MUST create a user exchange linked to the Run, the conversation and the agent call.
- **FR-010**: User messages and agent replies in user exchanges MUST NOT be subject to the workflow's input/output schemas, step contracts or result-structure validation.
- **FR-011**: User exchanges MUST NOT change the Run's status, result, output, routing, data passed between steps, or recorded Run history. Run lists and status filters keep showing the workflow's outcome.
- **FR-012**: User exchanges MUST have their own lifecycle: queued, running, waiting for approval, completed, failed, cancelled, interrupted.
- **FR-013**: The system MUST record, for each user exchange: message, sender, submission time, start/finish times, status changes, reply, tool activity, approvals, errors, policy denials and output (including reported changed files/paths), using the same visibility and masking rules as Run history.
- **FR-014**: The system MUST show exchange progress live, including streamed replies and agent thinking where the provider supplies them, consistent with agent steps in Runs.
- **FR-015**: After each exchange (workflow or user), the system MUST update the conversation's latest session reference so the next exchange continues from it.
- **FR-016**: Users MUST be able to cancel a queued or running user exchange. Cancelling MUST stop the provider work, and later queued messages MUST continue in order.

**During a running Run**

- **FR-017**: Users MUST be able to message conversations of a Run that is still running or waiting for a human. A message to a conversation whose workflow call is in progress MUST wait until that call ends.
- **FR-018**: Workflow calls and user messages to the same conversation MUST share one ordered queue. A workflow call that reuses a conversation MUST wait for an in-progress user exchange on it and then continue with the agent's updated context.
- **FR-019**: Cancelling a Run MUST NOT cancel user exchanges. The cancel confirmation MUST say how many user exchanges are still active.

**Unavailable conversations and fresh fallback**

- **FR-020**: When a conversation cannot be continued, the system MUST show the reason and MUST NOT deliver the message to any other session.
- **FR-021**: If the provider session is found missing when an exchange starts, the system MUST end that exchange as "conversation no longer available", mark the conversation unavailable, and MUST NOT retry in a new session automatically.
- **FR-022**: The system MUST offer "Start new conversation with Run context" as a separate action requiring explicit confirmation, for unavailable conversations whose agent still exists.
- **FR-023**: A fresh conversation MUST be seeded with the Run's input, the source call's prompt and output, and the Run's final output (bounded), and MUST be labeled as new in the list, the conversation view and the audit trail. It MUST follow all ordering, duplicate, policy and history rules.

**Access and policy**

- **FR-024**: Only the Run's initiator and organization admins/owners MAY send messages, start fresh conversations or cancel user exchanges. They MUST also currently hold run-execution permission and an active membership in an active organization. Other users who can read the Run MAY read its conversations.
- **FR-025**: The server MUST check access on every submission and again when an exchange starts.
- **FR-026**: Each exchange MUST be authorized against the *current* agent configuration, tool allowlist, workspace boundaries, credential policy and human-approval policy, never against the Run's stored snapshot.
- **FR-027**: Credentials for an exchange MUST be obtained under current credential policy for the sending user and organization, scoped to that exchange, and MUST NOT be read from the Run's stored state.
- **FR-028**: Actions that current policy marks as approval-gated MUST pause the exchange until an authorized approver decides, through the existing approval experience on the Run page.
- **FR-029**: Attempts to act outside the workspace's currently allowed destinations MUST be blocked before taking effect and recorded with the reason.
- **FR-030**: Refusals for Runs the user cannot read MUST NOT reveal whether the Run or conversation exists.
- **FR-031**: Every submission, access/policy decision, approval, cancellation, fresh conversation and unavailable outcome MUST be recorded in the organization's audit trail.

**Ordering, idempotency, durability, limits**

- **FR-032**: Each conversation MUST handle one exchange at a time, in order, across all users and all Studio instances.
- **FR-033**: Each submission MUST carry a submission identity. A repeat with the same identity for the same conversation MUST return the existing exchange without re-executing. Reusing the identity with different content MUST be refused.
- **FR-034**: The number of pending user messages per conversation MUST be bounded (default 5).
- **FR-035**: Conversations, exchanges and session references MUST be stored durably and survive refresh and restart.
- **FR-036**: On restart, running user exchanges MUST be marked interrupted (not re-run), and queued ones MUST proceed in order.
- **FR-037**: Session references MUST stay continuable for a workspace-configurable retention period (default 30 days after the conversation's last activity). Conversation history remains readable for as long as the Run's history.
- **FR-038**: Messages MUST be bounded (default 20,000 characters). Stored prompts, replies and outputs MUST be bounded consistently with Run output limits, with visible truncation notices.
- **FR-039**: User exchanges MUST use the same execution time limits and organization budget/quota controls as agent steps, with usage attributed to the sending user and the Run.
- **FR-040**: The capability MUST be generic: no dependency on a particular organization, workflow, agent, repository or destination.

### Key Entities

- **Agent Conversation**: The ongoing dialogue with one agent that began at a workflow agent call (or a fresh start with Run context). Attributes: Run, agent, step, turn identity (iteration/attempt/branch/item/subgraph path), provider, continuation kind (provider session vs. Studio-managed history), origin (workflow / fresh with Run context, with source conversation), latest session reference and chain, exchange count, availability and reason, in-progress state, created/last-activity times, retention deadline.
- **Conversation Exchange**: One message and its answer within a conversation. Attributes: conversation, sequence number, source (workflow call or user), sender (user) or workflow node invocation, submission identity (user), message (masked, bounded), status and transitions, reply, tool activity, approvals, errors, policy denials, output/reported artifacts, session reference before/after.
- **Conversation Audit Record**: An append-only organization audit entry for submissions, access/policy decisions, approvals, cancellations, fresh conversations and unavailable outcomes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In the fixture, 100% of new Runs record one conversation per agent call (or one per reused session), each with the workflow's prompt and the agent's reply as its first exchange.
- **SC-002**: In the fixture, 100% of user messages to a continuable conversation get a reply that correctly uses information available only from that conversation's earlier exchanges, over at least 20 trials per provider kind (resumable provider session; Studio-managed history).
- **SC-003**: In the two-agent fixture, a user can redirect the last agent's output (for example, "save it to the allowed folder") from the Run page in at most 3 interactions after the Run completes, and the file appears where requested.
- **SC-004**: In the mid-run fixture, messages to a finished agent's conversation are handled while the Run keeps running, and messages to a working agent wait and then run, in 100% of trials. The Run's final result matches a control Run with no user messages.
- **SC-005**: In the multi-agent fixture, users reach the intended conversation in 100% of scripted cases (parallel branches, loop iterations with and without session reuse, fan-out items), and no message reaches another conversation.
- **SC-006**: Every unavailable conversation shows one of the defined plain-language reasons. 0 unexplained disabled states.
- **SC-007**: In duplicate-submission tests (double submit, client retry, two tabs), 0 duplicate exchanges and 0 repeated side effects occur across at least 50 trials.
- **SC-008**: With up to 5 rapid messages, plus workflow calls on reused sessions, 100% of exchanges in a conversation run one at a time, in order.
- **SC-009**: After a Studio restart, 100% of recorded exchanges are visible with original content and status, and a conversation the provider still holds continues on the first attempt.
- **SC-010**: In access tests, 100% of message attempts by non-initiator members, demoted initiators, users without Run access and users from other organizations are refused. 100% of out-of-workspace actions and revoked tool/credential uses are blocked and recorded.
- **SC-011**: In every test, the Run's status, result, output and event history are identical before and after any number of user exchanges.
- **SC-012**: Studio never starts a fresh conversation without explicit confirmation (0 occurrences).
- **SC-013**: The acceptance-example Run either continues the writer agent's conversation and reports the updated documentation paths when access is authorized, or, if it predates conversation recording, shows "No conversation was recorded" and offers only the explicit fresh option.

## Assumptions

- Run-execution permission and organization roles (owner, admin, member, viewer) follow the existing role model. "Initiator" is the user recorded as having started the Run. Runs started by schedules, triggers or services have no user initiator, so only admins/owners can message their conversations.
- Reading conversations follows existing Run visibility. Only messaging, fresh starts and cancellation are restricted per FR-024.
- "Without workflow input validation" refers to workflow data checks (schemas, contracts, result structure). Security, access, tool, credential, destination and approval policies always apply.
- Conversations use the agent's *current* configuration; the Run's snapshot is shown for reference only.
- Destinations such as documentation repositories are reachable only when the workspace's existing destination and tool configuration permit them; this feature adds no new destination types.
- Defaults (5 pending messages per conversation, 20,000-character messages, 30-day session retention) are starting values, configurable per workspace.
- Runs created before this feature have no recorded conversations and show "No conversation was recorded". The acceptance-example Run is expected to exercise this path.
- A public, reproducible fixture (a deterministic stand-in provider that supports resume and records side effects, plus fixture workflows) is provided for automated acceptance tests. Real providers are checked manually with the acceptance example when credentials and destination access are available.
- Code-grounded findings that informed planning are in [planning-notes.md](./planning-notes.md); final decisions are in [research.md](./research.md).

## Dependencies

- Existing in-Run session continuation (session modes, recorded session state, per-provider resume) and short-term conversation history for API agents.
- Existing Run access control, organization roles/permissions, and organization activity/membership checks.
- Existing credential broker / gateway for turn-scoped credentials.
- Existing tool allowlists, workspace boundaries and human-approval flows on the Run page.
- Existing live Run event streaming and agent thinking presentation.
