import fs from "node:fs";

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GH_BINARY_RE = /(?:^|[/\\])gh(?:\.exe)?$/;
const REST_PULLS_ENDPOINT_RE =
	/^\/?repos\/(?:[A-Za-z0-9_.-]+|\{[^/\s{}]+\}|:[A-Za-z0-9_.-]+)\/(?:[A-Za-z0-9_.-]+|\{[^/\s{}]+\}|:[A-Za-z0-9_.-]+)\/pulls(?:\?.*)?$/;
const EXIT_CODE_RE = /exited with code\s+(\d+)/i;
const PR_URL_RE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/(\d+)/;

const PR_CREATE_VALUE_FLAGS = new Set([
	"-t",
	"--title",
	"-b",
	"--body",
	"-B",
	"--base",
	"-H",
	"--head",
	"-R",
	"--repo",
	"-F",
	"--body-file",
	"-a",
	"--assignee",
	"-l",
	"--label",
	"-m",
	"--milestone",
	"-p",
	"--project",
	"-r",
	"--reviewer",
	"-T",
	"--template",
]);

const API_VALUE_FLAGS = new Set([
	"-X",
	"--method",
	"-f",
	"-F",
	"--field",
	"--raw-field",
	"--input",
	"-H",
	"--header",
	"-q",
	"--jq",
	"-t",
	"--template",
	"--cache",
	"--hostname",
	"-p",
	"--preview",
]);

function stripHeredocs(commandLine) {
	// Remove heredoc bodies while preserving the command line header.
	return commandLine.replace(
		/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\t*\2(?=\n|$)/g,
		"",
	);
}

function splitSubcommands(commandLine) {
	const cleaned = stripHeredocs(commandLine);
	const subcommands = [];
	let current = [];
	let buf = "";
	let inToken = false;
	let quoted = false;
	let quoteChar = "";

	const pushToken = () => {
		if (inToken) {
			current.push({ value: buf, quoted });
			buf = "";
			inToken = false;
			quoted = false;
		}
	};

	const pushSubcommand = () => {
		pushToken();
		if (current.length > 0) {
			subcommands.push(current);
			current = [];
		}
	};

	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i];
		const next = cleaned[i + 1];

		if (quoteChar) {
			if (quoteChar === '"' && ch === "\\" && next !== undefined) {
				buf += next;
				i++;
				continue;
			}
			if (ch === quoteChar) {
				quoteChar = "";
				continue;
			}
			buf += ch;
			continue;
		}

		if (ch === "'" || ch === '"') {
			quoteChar = ch;
			if (!inToken) {
				quoted = true;
			}
			inToken = true;
			continue;
		}

		if (ch === "\\" && next !== undefined) {
			buf += next;
			inToken = true;
			i++;
			continue;
		}

		if (ch === "\n" || ch === ";") {
			pushSubcommand();
			continue;
		}

		if (ch === "&" || ch === "|") {
			if (next === ch) {
				i++;
			}
			pushSubcommand();
			continue;
		}

		if (/\s/.test(ch)) {
			pushToken();
			continue;
		}

		buf += ch;
		inToken = true;
	}

	pushSubcommand();
	return subcommands;
}

function isGhPrCreateSubcommand(args) {
	for (let i = 0; i < args.length; i++) {
		const token = args[i];
		if (!token.quoted && (token.value === "--dry-run" || token.value === "--help" || token.value === "-h")) {
			return false;
		}
		if (!token.quoted && PR_CREATE_VALUE_FLAGS.has(token.value)) {
			i++;
		}
	}
	return true;
}

function isGhApiPrCreateSubcommand(args) {
	let method = null;
	let hasBodyField = false;
	let matchesPullsEndpoint = false;

	for (let i = 0; i < args.length; i++) {
		const token = args[i];
		const val = token.value;

		if (!token.quoted && (val === "--help" || val === "-h")) {
			return false;
		}

		if (!token.quoted && (val === "-X" || val === "--method")) {
			const nextVal = args[i + 1]?.value;
			if (nextVal) {
				method = nextVal.toUpperCase();
				i++;
			}
			continue;
		}

		if (!token.quoted && val.startsWith("--method=")) {
			method = val.slice("--method=".length).toUpperCase();
			continue;
		}

		if (!token.quoted && val.startsWith("-X") && val.length > 2) {
			method = val.slice(2).toUpperCase();
			continue;
		}

		if (
			!token.quoted &&
			(val === "-f" ||
				val === "-F" ||
				val === "--field" ||
				val === "--raw-field" ||
				val === "--input")
		) {
			hasBodyField = true;
			i++;
			continue;
		}

		if (
			!token.quoted &&
			(val.startsWith("-f") ||
				val.startsWith("-F") ||
				val.startsWith("--field=") ||
				val.startsWith("--raw-field=") ||
				val.startsWith("--input="))
		) {
			hasBodyField = true;
			continue;
		}

		if (!token.quoted && API_VALUE_FLAGS.has(val)) {
			i++;
			continue;
		}

		if (!token.quoted && val.startsWith("-")) {
			continue;
		}

		if (REST_PULLS_ENDPOINT_RE.test(val)) {
			matchesPullsEndpoint = true;
		}
	}

	if (!matchesPullsEndpoint) {
		return false;
	}
	if (method === "POST") {
		return true;
	}
	return method === null && hasBodyField;
}

function isPrCreationCommand(commandLine) {
	if (!commandLine) {
		return false;
	}

	for (const tokens of splitSubcommands(commandLine)) {
		let idx = 0;
		while (idx < tokens.length && !tokens[idx].quoted && ENV_ASSIGNMENT_RE.test(tokens[idx].value)) {
			idx++;
		}

		const cmd = tokens[idx];
		if (!cmd || cmd.quoted || !GH_BINARY_RE.test(cmd.value)) {
			continue;
		}

		const sub1 = tokens[idx + 1];
		const sub2 = tokens[idx + 2];

		if (sub1 && !sub1.quoted && sub1.value === "pr" && sub2 && !sub2.quoted && sub2.value === "create") {
			if (isGhPrCreateSubcommand(tokens.slice(idx + 3))) {
				return true;
			}
		}

		if (sub1 && !sub1.quoted && sub1.value === "api") {
			if (isGhApiPrCreateSubcommand(tokens.slice(idx + 2))) {
				return true;
			}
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
		'- Otherwise, call `define_subagent` with a distinct runtime name (e.g. `casaops-pr-reviewer`, `enable_write_tools: true` so it can run `gh` read/review commands, and strictly forbidden from editing source files) followed by `invoke_subagent`, instructing it to follow `.agents/skills/pr-review/SKILL.md` and `AGENTS.md`.',
		'- Select `Model` per `.agents/skills/pr-review/SKILL.md`: use `"flash"` by default for docs, specs, chores, tests, and routine UI PRs; use `"inherit"` for PRs touching `src/domain/`, hooks/security scripts, storage migrations, or large multi-file refactors.',
		`- Have the subagent audit PR #${prNumber}, post a consolidated GitHub PR review (with inline comments for findings), and report its verdict back to you.`,
	].join("\n");

	process.stdout.write(
		JSON.stringify({
			overwriteResult: `${result}\n\n${directive}\n`,
		}),
	);
}

main();
