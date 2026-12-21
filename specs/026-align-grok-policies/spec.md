# Feature Specification: Align Configurations with Grok Build Policies

**Feature Branch**: `026-align-grok-policies`

**Created**: 2026-12-20

**Status**: Ready for planning

**Input**: User description: "Since cursor has became grok build, review every cursor related configurations and update them with new grok policies."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Develop with current Grok Build policies (Priority: P1)

As a developer opening this repository in Grok Build, I receive current project instructions, skill availability, and workspace safety policies so that agent sessions follow the current Grok Build rules.

**Why this priority**: This is the core of the request. After the product rename, stale or missing workspace policy makes every agent session less reliable and can apply the wrong instructions.

**Independent Test**: Open the repository in the Grok Build interactive workspace and in the Grok Build terminal assistant. Confirm that discovered project instructions, skills, and workspace policies match the reviewed repository configuration, and that active guidance uses current Grok Build names.

**Acceptance Scenarios**:

1. **Given** a clean checkout of this repository, **When** a developer starts a Grok Build interactive session at the repository root, **Then** the agent receives current project instructions that describe how to work in this codebase, and those instructions use Grok Build as the product name except where a compatibility identifier is still required.
2. **Given** the same checkout, **When** a developer starts a Grok Build terminal session at the repository root, **Then** the session discovers the same essential project instructions and the same set of project skills that the repository intends to share.
3. **Given** the reviewed workspace policies, **When** an agent session attempts a normal in-workspace edit and a normal in-workspace command, **Then** those actions remain allowed under the repository's current safety policy, and actions that the policy forbids stay blocked or require approval according to that policy.
4. **Given** project skills used for specification and implementation workflows, **When** a developer invokes one of those skills by name, **Then** the skill is discoverable and its instructions describe current Grok Build behavior.
5. **Given** agent instruction files that Grok Build loads automatically, **When** a session starts, **Then** those files contain durable project working rules, and temporary status notes or generated boilerplate are absent from that always-loaded guidance.
6. **Given** a Cursor-era configuration location that Grok Build still reads, **When** the update is complete, **Then** that location remains available if removing it would hide instructions, skills, or workspace policy from a supported surface, and a native Grok Build location is present when a supported surface would otherwise miss shared policy.

---

### User Story 2 - Review every Cursor-related configuration (Priority: P2)

As a maintainer, I can see a complete review of every Cursor-related configuration in this repository, with a recorded disposition for each item, so that every change is justified against current Grok Build policy.

**Why this priority**: The request is to review every Cursor-related configuration. A complete inventory makes the update auditable.

**Independent Test**: Compare the published review against a fresh search of the repository for Cursor-related configuration. Every matching configuration item appears once, with a disposition of updated, retained for compatibility, relocated, or excluded with a reason.

**Acceptance Scenarios**:

1. **Given** the current repository, **When** a maintainer requests the review, **Then** the review lists every Cursor-related configuration owned by this repository, including agent instructions, skills, ignore rules, specification-kit integration settings, saved plans, environment examples, worker setup, and product documentation that configures the Cursor agent backend.
2. **Given** that inventory, **When** a maintainer inspects any item, **Then** the item shows its current purpose, whether Grok Build still reads it, the Grok Build policy that now applies, and the chosen disposition.
3. **Given** two configuration items that currently give the same instruction in different places, **When** the review is complete, **Then** the repository presents one consistent instruction for the same Grok Build surface, or the remaining difference is documented as an intentional surface-specific rule.
4. **Given** a configuration that exists only for user-machine or organization-admin settings, **When** the review classifies it, **Then** it is marked out of scope for a repository change and the reason is recorded.
5. **Given** specification-kit integration settings that currently identify the assistant as Cursor, **When** the review is complete, **Then** those settings identify the current Grok Build assistant path, or they remain with a recorded compatibility reason if the kit still requires the old identifier.
6. **Given** the published review and updated configuration, **When** a maintainer inspects them, **Then** they contain no usable secrets, tokens, or live credentials.

---

### User Story 3 - Keep Studio Cursor agent setup accurate (Priority: P3)

As a Studio operator, I can still configure and run the existing Cursor CLI agent backend using repository configuration and documentation that match current Grok Build policy, and agents already saved with the Cursor provider continue to run.

**Why this priority**: This repository also configures a Cursor CLI worker for Studio. Operators need accurate setup after the rename, and existing agents must keep running.

**Independent Test**: Follow only the updated operator configuration and documentation to prepare a Cursor CLI agent, then start a run with an already-saved Cursor provider agent. The setup succeeds, the saved agent still resolves, and the documented approval, credential, and install behavior match current Grok Build policy for that CLI.

**Acceptance Scenarios**:

1. **Given** an operator following the repository's example environment and setup documentation, **When** they configure the Cursor CLI agent backend, **Then** the documented product name, install source, credential requirement, and approval behavior match current Grok Build policy for that CLI.
2. **Given** an existing Studio agent saved with the Cursor provider, **When** an authorized user starts a run after the configuration update, **Then** the agent still resolves and can execute with the same credential delivery model.
3. **Given** the worker image and operator docs, **When** an operator checks the pinned CLI version and install location, **Then** those values still match the configuration that the image actually uses, and any Grok Build rename of the CLI is reflected while the compatibility executable name that Studio currently launches remains available.
4. **Given** English and Persian product docs that mention the Cursor agent backend, **When** an operator reads either language, **Then** both describe the same current setup rules.
5. **Given** the completed configuration update, **When** a maintainer inspects discovered Grok Build project configuration on both supported surfaces and starts a saved Studio Cursor agent, **Then** both checks succeed.

---

### Edge Cases

- A configuration still uses a Cursor path or identifier because Grok Build continues to read that compatibility location. The review retains it and records why a rename would break discovery.
- The interactive workspace and the terminal assistant discover different instruction or skill locations. Shared guidance is placed where both surfaces can load it, and surface-specific files are identified as such.
- Root or nested agent instruction files currently contain completed-work notes or generated framework text. The review replaces or relocates that content so agents follow durable project guidance.
- Duplicate copies of the same skill exist in more than one discovery location. After the update, a session receives one version of that skill.
- An optional policy file is absent. Grok Build defaults apply, and the review records whether the repository should add an explicit policy or keep the default.
- Team-admin or machine-level Grok Build policy overrides a repository setting. The repository cannot weaken those higher-priority policies, and the review states that limit.
- Saved Studio agents, credential aliases, and provider identifiers still use the Cursor name. Compatibility identifiers remain until a separate product change retires them.
- A Cursor-related match is only a user-interface pointer style, a third-party package name, or historical specification evidence. Those items are excluded from the configuration update and listed as exclusions.
- Operator documentation currently points at Cursor install or download locations that Grok Build has replaced. The update uses the current official location, or records that the legacy location still works.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The project MUST review every Cursor-related configuration owned by this repository and MUST produce a complete inventory with one disposition per item: updated, retained for compatibility, relocated, or excluded with a reason.
- **FR-002**: Project agent instructions MUST present current, durable guidance for working in this repository and MUST use Grok Build as the product name, except where a compatibility identifier is still required for discovery or for Studio's saved Cursor provider.
- **FR-003**: Project instructions MUST be discoverable by both the Grok Build interactive workspace and the Grok Build terminal assistant, so a session on either surface receives the repository's essential working rules.
- **FR-004**: Agent instruction files MUST contain project working rules. Completed-work status reports, generated framework boilerplate that is outside project policy, and other temporary notes MUST be removed from always-loaded instruction files or moved to a location that Grok Build does not load as instructions.
- **FR-005**: Project skills used for day-to-day repository workflows MUST remain discoverable, MUST present one version of each skill, and MUST describe Grok Build behavior wherever those skills previously described Cursor-only behavior.
- **FR-006**: Workspace safety configuration MUST follow current Grok Build policy for command isolation, file-read boundaries, indexing or ignore rules, tool approval, and connected-tool access. The repository MUST keep the least privilege already required by Studio's local development workflow and MUST leave any missing optional policy as an explicit documented choice between Grok Build defaults and a tighter repository policy.
- **FR-007**: Compatibility locations that Grok Build still reads for Cursor-era configuration MUST be retained when removing them would hide instructions, skills, ignore rules, or other policy from a supported surface.
- **FR-008**: Native Grok Build configuration MUST be added where a supported surface would otherwise miss repository policy that the interactive workspace already receives through a Cursor compatibility location.
- **FR-009**: Specification-kit integration settings that currently identify the assistant as Cursor MUST be reviewed and updated so they identify the current Grok Build assistant path, or they MUST be retained with a recorded compatibility reason if the kit still requires the old identifier.
- **FR-010**: Operator configuration examples and setup documentation for the Studio Cursor CLI agent backend MUST match current Grok Build policy for product naming, install source, credential delivery, executable allowlisting, and local versus container approval behavior.
- **FR-011**: Existing Studio agents saved with the Cursor provider, existing credential environment mappings, and existing worker launch names MUST continue to work after the configuration update.
- **FR-012**: English and Persian product documentation that describes Cursor-related setup MUST stay consistent with each other and with the updated configuration.
- **FR-013**: Secrets, personal access tokens, and live credentials MUST remain server-side and MUST stay out of agent instruction files, skill files, example files, and the review inventory in usable form.
- **FR-014**: The update MUST leave user-home settings, team dashboard rules, and organization device-management policies unchanged, because those are outside repository-owned configuration.
- **FR-015**: After the update, a maintainer MUST be able to verify the result by inspecting discovered Grok Build project configuration on both supported surfaces and by confirming that a saved Studio Cursor agent still starts.

### Key Entities

- **Cursor-related configuration**: A repository-owned setting, instruction, skill, ignore rule, integration record, environment example, worker setup value, or setup document that currently refers to Cursor or is still read by Grok Build through Cursor compatibility.
- **Review record**: The inventory entry for one configuration item, including current purpose, Grok Build policy that applies, surfaces that read it, and disposition.
- **Project instruction**: Durable guidance that Grok Build loads for agent sessions in this repository.
- **Project skill**: A named, reusable workflow package that Grok Build can discover and invoke.
- **Workspace policy**: Repository rules for isolation, ignored files, approvals, and connected tools.
- **Studio Cursor agent setup**: Operator configuration and documentation used to install, authenticate, and run the Cursor CLI agent backend while saved provider identity stays compatible.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A maintainer can account for 100% of Cursor-related repository configurations in one review, and each item has exactly one recorded disposition.
- **SC-002**: In a clean interactive session and a clean terminal session at the repository root, the essential project instructions are discovered on both surfaces with no conflicting always-loaded guidance.
- **SC-003**: 100% of repository-owned agent instruction files that Grok Build loads automatically contain durable project guidance.
- **SC-004**: A developer can invoke each intended project skill by name, and a session loads one copy of each skill.
- **SC-005**: An operator can complete Cursor CLI agent setup using only the updated examples and documentation in under 15 minutes, excluding time spent obtaining a credential.
- **SC-006**: 100% of previously saved Studio agents that use the Cursor provider still resolve and can start after the configuration update.
- **SC-007**: English and Persian operator docs that mention the Cursor agent backend agree on product name, credential requirement, and local versus container approval behavior.
- **SC-008**: A follow-up review of active agent instructions, skills, and operator setup docs finds Cursor product references only where the inventory explicitly retained a compatibility identifier.

## Assumptions

- "Cursor has become Grok Build" means the Cursor desktop agent is now Grok Build, with a companion terminal assistant, while many Cursor-era repository locations remain readable for compatibility.
- "Every Cursor-related configuration" means every configuration owned by this repository. User-home settings, team dashboard rules, and organization device-management policies are out of scope because they are stored outside this repository.
- Studio's saved Cursor provider identity, credential variable names, and current worker executable name stay in place for compatibility. This feature updates configuration and documentation to current Grok Build policy and keeps the Studio provider available.
- Grok Build still reads the existing Cursor compatibility locations used by this repository. Native Grok Build locations are added only where a supported surface would otherwise miss shared policy.
- The interactive Grok Build workspace is the primary surface, and the terminal assistant is also in scope because developers and automation in this environment can use it.
- Optional repository policies that do not exist today stay at Grok Build defaults unless the review finds that current Studio development requires an explicit tighter rule.
- Historical feature specifications and completed-work notes may keep Cursor names as historical evidence after those notes are removed from always-loaded agent instructions.
- User-interface cursor styles, third-party packages whose names contain "cursor", and generated lockfile entries are outside Cursor product configuration.
- Current Grok Build published documentation, last checked 2026-12-20, is the source of truth for policy names and discovery rules.
- The project constitution file is still an unfilled template, so this feature follows the request and existing repository documentation.
