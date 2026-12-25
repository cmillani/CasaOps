import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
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
				CommandLine: 'gh pr create --base main --head feat/dag --title "feat: add dag" --body "desc"',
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
});

test("triggers review directive when gh api creates a PR via REST POST", () => {
	const originalResult =
		'The command exited with code 0\nOutput:\n{"number":7,"html_url":"https://github.com/cmillani/CasaOps/pull/7"}\n';
	const out = runHook({
		hookEventName: "PostToolUse",
		conversationId: "conv-root",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-2",
			name: "run_command",
			args: {
				CommandLine:
					'gh api -X POST repos/cmillani/CasaOps/pulls -f title="feat: x" -f head=feat/x -f base=main',
			},
		},
		result: originalResult,
		error: "",
	});

	assert.ok(typeof out.overwriteResult === "string");
	assert.match(out.overwriteResult, /#7/);
	assert.match(out.overwriteResult, /https:\/\/github\.com\/cmillani\/CasaOps\/pull\/7/);
});

test("triggers review directive when gh api uses implicit POST with -f fields", () => {
	const originalResult =
		'{"number":9,"html_url":"https://github.com/cmillani/CasaOps/pull/9"}\n';
	const out = runHook({
		hookEventName: "PostToolUse",
		conversationId: "conv-root",
		rootConversationId: "conv-root",
		toolCall: {
			id: "tool-3",
			name: "run_command",
			args: {
				CommandLine:
					'gh api repos/cmillani/CasaOps/pulls -f title="docs: spec" -f head=docs/spec -f base=main',
			},
		},
		result: originalResult,
		error: "",
	});

	assert.ok(typeof out.overwriteResult === "string");
	assert.match(out.overwriteResult, /#9/);
});

test("does not trigger on gh pr view, list, review, or posting PR review comments", () => {
	const nonCreateCommands = [
		"gh pr view 42 --json url",
		"gh pr list --state open",
		"gh pr comment 42 --body 'looks good'",
		"gh api repos/cmillani/CasaOps/pulls",
		"gh api -X GET repos/cmillani/CasaOps/pulls",
		"gh api -X POST repos/cmillani/CasaOps/pulls/42/reviews --input -",
		"gh api -X POST repos/cmillani/CasaOps/pulls/42/comments -f body='hi'",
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
		result: "The command exited with code 1\nOutput:\nhttps://github.com/cmillani/CasaOps/pull/12\n",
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
