import fs from "node:fs";

const GH_PR_CREATE_RE = /(?:^|[\s;&|()])(?:[^\s"'`]*\/)?gh\s+pr\s+create(?:\s|$)/;
const GH_API_RE = /(?:^|[\s;&|()])(?:[^\s"'`]*\/)?gh\s+api(?:\s|$)/;
const REST_PULLS_ENDPOINT_RE = /\/?repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pulls(?=$|[\s"'?])/;
const EXPLICIT_POST_RE = /(?:-X|--method)(?:=|\s+)POST\b/i;
const EXPLICIT_NON_POST_RE = /(?:-X|--method)(?:=|\s+)(?:GET|PUT|PATCH|DELETE|HEAD)\b/i;
const BODY_FIELD_RE = /(?:^|\s)(?:-f|-F|--field|--raw-field|--input)\b/;
const DRY_RUN_OR_HELP_RE = /(?:^|\s)(?:--dry-run|--help|-h)(?:\s|$)/;
const EXIT_CODE_RE = /exited with code\s+(\d+)/i;
const PR_URL_RE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/(\d+)/;

function isPrCreationCommand(commandLine) {
	if (!commandLine || DRY_RUN_OR_HELP_RE.test(commandLine)) {
		return false;
	}
	if (GH_PR_CREATE_RE.test(commandLine)) {
		return true;
	}
	if (GH_API_RE.test(commandLine) && REST_PULLS_ENDPOINT_RE.test(commandLine)) {
		if (EXPLICIT_POST_RE.test(commandLine)) {
			return true;
		}
		if (!EXPLICIT_NON_POST_RE.test(commandLine) && BODY_FIELD_RE.test(commandLine)) {
			return true;
		}
	}
	return false;
}

function main() {
	let raw = "";
	try {
		raw = fs.readFileSync(0, "utf8");
	} catch {
		process.stdout.write("{}");
		return;
	}

	let payload;
	try {
		payload = JSON.parse(raw);
	} catch {
		process.stdout.write("{}");
		return;
	}

	if (!payload || typeof payload !== "object") {
		process.stdout.write("{}");
		return;
	}

	// Guard against recursive triggers inside subagents.
	if (
		payload.rootConversationId &&
		payload.conversationId &&
		payload.conversationId !== payload.rootConversationId
	) {
		process.stdout.write("{}");
		return;
	}

	const toolName = payload.toolCall?.name;
	if (toolName && toolName !== "run_command") {
		process.stdout.write("{}");
		return;
	}

	if (payload.error) {
		process.stdout.write("{}");
		return;
	}

	const args = payload.toolCall?.args ?? {};
	const commandLine =
		typeof args.CommandLine === "string"
			? args.CommandLine
			: typeof args.command === "string"
				? args.command
				: "";

	if (!isPrCreationCommand(commandLine)) {
		process.stdout.write("{}");
		return;
	}

	const result = typeof payload.result === "string" ? payload.result : "";
	const exitMatch = result.match(EXIT_CODE_RE);
	if (exitMatch && exitMatch[1] !== "0") {
		process.stdout.write("{}");
		return;
	}

	const prMatch = result.match(PR_URL_RE);
	if (!prMatch) {
		process.stdout.write("{}");
		return;
	}

	const prUrl = prMatch[0];
	const prNumber = prMatch[1];

	const directive = [
		"[HOOK: PR CREATED — MANDATORY REVIEW TRIGGER]",
		`Pull Request #${prNumber} (${prUrl}) was just created.`,
		"Before finishing your turn, immediately spawn an independent PR reviewer subagent:",
		'- Prefer the custom `pr-reviewer` subagent via `invoke_subagent` if available.',
		'- Otherwise, call `define_subagent` (with `enable_write_tools: true` so it can run `gh` read/review commands, and strictly forbidden from editing source files) followed by `invoke_subagent`, instructing it to follow `.agents/skills/pr-review/SKILL.md` and `AGENTS.md`.',
		`- Have the subagent audit PR #${prNumber}, post a consolidated GitHub PR review (with inline comments for findings), and report its verdict back to you.`,
	].join("\n");

	process.stdout.write(
		JSON.stringify({
			overwriteResult: `${result}\n\n${directive}\n`,
		}),
	);
}

main();
