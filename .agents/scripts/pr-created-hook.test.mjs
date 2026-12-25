import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENTS_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(AGENTS_DIR, "..");
const HOOKS_JSON = path.join(AGENTS_DIR, "hooks.json");
const HOOK_SCRIPT = path.join(__dirname, "pr-created-hook.mjs");

function runHook(input) {
	const stdin = typeof input === "string" ? input : JSON.stringify(input);
	const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
		input: stdin,
		encoding: "utf8",
	});
	assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
	return JSON.parse(res.stdout);
}

function runConfiguredHook(input, cwd) {
	const hooksConfig = JSON.parse(fs.readFileSync(HOOKS_JSON, "utf8"));
	const command = hooksConfig["pr-review-trigger"].PostToolUse[0].hooks[0].command;
	const res = spawnSync(command, {
		cwd,
		shell: true,
		input: JSON.stringify(input),
		encoding: "utf8",
	});
	assert.equal(
		res.status,
		0,
		`configured hook command failed in ${cwd} (exit ${res.status}): ${res.stderr}`,
	);
	return JSON.parse(res.stdout);
}

test("hooks.json command executes cleanly from both .agents/ and repository root", () => {
	const payload = {
		hookEventName: "PostToolUse",
		conversationId: "conv-root",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-wiring",
			name: "run_command",
			args: {
				CommandLine: 'gh pr create --base main --head feat/x --title "feat: x" --body "desc"',
			},
		},
		result: "https://github.com/cmillani/CasaOps/pull/99\n",
		error: "",
	};

	const fromAgentsDir = runConfiguredHook(payload, AGENTS_DIR);
	assert.match(fromAgentsDir.overwriteResult, /#99/);

	const fromRepoRoot = runConfiguredHook(payload, REPO_ROOT);
	assert.match(fromRepoRoot.overwriteResult, /#99/);
});

test("triggers review directive when gh pr create succeeds", () => {
	const originalResult =
		"The command exited with code 0\nOutput:\nhttps://github.com/cmillani/CasaOps/pull/42\n";
	const out = runHook({
		hookEventName: "PostToolUse",
		conversationId: "conv-root",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-1",
			name: "run_command",
			args: {
				CommandLine:
					'gh pr create --base main --head feat/dag --title "feat: add dag" --body "desc"',
			},
		},
		result: originalResult,
		error: "",
	});

	assert.ok(typeof out.overwriteResult === "string");
	assert.ok(out.overwriteResult.startsWith(originalResult));
	assert.match(out.overwriteResult, /PR CREATED — MANDATORY REVIEW TRIGGER/);
	assert.match(out.overwriteResult, /#42/);
	assert.match(out.overwriteResult, /https:\/\/github\.com\/cmillani\/CasaOps\/pull\/42/);
	assert.match(out.overwriteResult, /pr-reviewer/);
	assert.match(out.overwriteResult, /"flash"/);
	assert.match(out.overwriteResult, /"inherit"/);
});

test("triggers when --dry-run, --help, or -h appear inside PR title or body", () => {
	const commands = [
		'gh pr create --base main --head fix/cli --title "fix: handle --dry-run flag" --body "Fixes -h and --help parsing"',
		'gh pr create --base main --head fix/cli --title "fix: cli" --body "$(cat <<\'EOF\'\nSupports --dry-run and -h flags.\nEOF\n)"',
	];

	for (const cmd of commands) {
		const out = runHook({
			hookEventName: "PostToolUse",
			conversationId: "conv-root",
			rootConversationId: "conv-root",
			toolCall: {
				id: "tool-body-flags",
				name: "run_command",
				args: { CommandLine: cmd },
			},
			result: "https://github.com/cmillani/CasaOps/pull/55\n",
			error: "",
		});
		assert.ok(typeof out.overwriteResult === "string", `expected trigger for: ${cmd}`);
		assert.match(out.overwriteResult, /#55/);
	}
});

test("triggers review directive when gh api creates a PR via REST POST (including placeholders and attached -XPOST)", () => {
	const commands = [
		'gh api -X POST repos/cmillani/CasaOps/pulls -f title="feat: x" -f head=feat/x -f base=main',
		'gh api -XPOST repos/cmillani/CasaOps/pulls -f title="feat: x" -f head=feat/x -f base=main',
		'gh api --method="POST" /repos/{owner}/{repo}/pulls',
		'gh api -X POST repos/:owner/:repo/pulls -f title="feat: x" -f head=feat/x -f base=main',
		'gh api repos/cmillani/CasaOps/pulls --input="pr.json"',
		'gh api repos/cmillani/CasaOps/pulls -f title="docs: spec" -f head=docs/spec -f base=main',
	];

	for (const cmd of commands) {
		const out = runHook({
			hookEventName: "PostToolUse",
			conversationId: "conv-root",
			rootConversationId: "conv-root",
			toolCall: {
				id: "tool-api-post",
				name: "run_command",
				args: { CommandLine: cmd },
			},
			result: '{"number":7,"html_url":"https://github.com/cmillani/CasaOps/pull/7"}\n',
			error: "",
		});
		assert.ok(typeof out.overwriteResult === "string", `expected trigger for: ${cmd}`);
		assert.match(out.overwriteResult, /#7/);
	}
});

test("does not trigger on non-creating gh commands, dry-run/help, quoted -X GET, or commit messages", () => {
	const nonCreateCommands = [
		"gh pr view 42 --json url",
		"gh pr list --state open",
		"gh pr comment 42 --body 'looks good'",
		"gh pr create --dry-run --title 'test' --body 'test'",
		"gh pr create --help",
		"gh pr create -h",
		"gh api repos/cmillani/CasaOps/pulls",
		"gh api -X GET repos/cmillani/CasaOps/pulls",
		'gh api -X "GET" repos/cmillani/CasaOps/pulls -f state=open',
		'gh api -X"GET" repos/cmillani/CasaOps/pulls -f state=open',
		'gh api --method="GET" repos/cmillani/CasaOps/pulls -f state=open',
		"gh api -XGET repos/cmillani/CasaOps/pulls -f state=open",
		"gh api --method=GET repos/cmillani/CasaOps/pulls -f state=open",
		"gh api -X POST repos/cmillani/CasaOps/pulls/42/reviews --input -",
		"gh api -X POST repos/cmillani/CasaOps/pulls/42/comments -f body='hi'",
		'git commit -m "docs: mention gh pr create in guidelines"',
	];

	for (const cmd of nonCreateCommands) {
		const out = runHook({
			hookEventName: "PostToolUse",
			conversationId: "conv-root",
			rootConversationId: "conv-root",
			toolCall: {
				id: "tool-x",
				name: "run_command",
				args: { CommandLine: cmd },
			},
			result: "https://github.com/cmillani/CasaOps/pull/42\n",
			error: "",
		});
		assert.deepEqual(out, {}, `should not trigger for: ${cmd}`);
	}
});

test("does not trigger inside a subagent conversation to avoid recursion", () => {
	const out = runHook({
		hookEventName: "PostToolUse",
		conversationId: "conv-subagent",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-4",
			name: "run_command",
			args: { CommandLine: 'gh pr create --base main --head x --title "t" --body "b"' },
		},
		result: "https://github.com/cmillani/CasaOps/pull/12\n",
		error: "",
	});

	assert.deepEqual(out, {});
});

test("does not trigger when command fails or returns an error", () => {
	const failedExit = runHook({
		hookEventName: "PostToolUse",
		conversationId: "conv-root",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-5",
			name: "run_command",
			args: { CommandLine: 'gh pr create --base main --head x --title "t" --body "b"' },
		},
		result:
			"The command exited with code 1\nOutput:\nhttps://github.com/cmillani/CasaOps/pull/12\n",
		error: "",
	});
	assert.deepEqual(failedExit, {});

	const withError = runHook({
		hookEventName: "PostToolUse",
		conversationId: "conv-root",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-6",
			name: "run_command",
			args: { CommandLine: 'gh pr create --base main --head x --title "t" --body "b"' },
		},
		result: "https://github.com/cmillani/CasaOps/pull/12\n",
		error: "command failed",
	});
	assert.deepEqual(withError, {});
});

test("fails open with empty JSON object on malformed stdin", () => {
	const out = runHook("not valid json {{{");
	assert.deepEqual(out, {});
});
