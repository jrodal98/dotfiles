import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const TOOL_NAME = "terminal_rename";
const MAX_LABEL_LENGTH = 60;

type TerminalTarget = "tmux" | "wezterm";

function terminalTarget(): TerminalTarget | undefined {
	if (process.env.TMUX) return "tmux";
	if (process.env.WEZTERM_PANE) return "wezterm";
	return undefined;
}

function tmuxTargetArgs(): string[] {
	return process.env.TMUX_PANE ? ["-t", process.env.TMUX_PANE] : [];
}

function normalizeLabel(label: string): string {
	const normalized = label.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
	if (!normalized) throw new Error("Terminal label cannot be empty");
	return normalized;
}

// This text must be identical on every turn. Anthropic thinking signatures
// are bound to the system prompt, so a prompt that differs between turns
// (a first-turn instruction, then the current window name) invalidates the
// previous turn's thinking blocks with a 400. The last name set is already
// visible in the conversation history as the `terminal_rename` result, so
// no per-turn state or tmux query is needed here.
const TERMINAL_NAMING_SECTION =
	"Call `terminal_rename` once at the start of a conversation, with a short 2-4 word label reflecting the conversation topic. It renames the tmux window when tmux is active; otherwise it renames the current WezTerm tab. Do not rename on every response; rename again only when the conversation topic has shifted significantly. The name you last set is visible in the conversation history as the result of your earlier `terminal_rename` call.";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: TOOL_NAME,
		label: "Rename Terminal",
		description:
			"Rename the current tmux window, or the current WezTerm tab when tmux is not active, to reflect the conversation topic.",
		promptSnippet: "Rename the current tmux window or WezTerm tab for the active conversation",
		promptGuidelines: [
			"Use terminal_rename when the conversation topic has shifted significantly from the current terminal name.",
		],
		parameters: Type.Object({
			label: Type.String({
				minLength: 1,
				maxLength: MAX_LABEL_LENGTH,
				description: "Short 2-4 word label, such as 'debug zsh config' or 'ansible homebrew task'",
			}),
		}),
		async execute(_toolCallId, params, signal) {
			const target = terminalTarget();
			if (!target) {
				return {
					content: [{ type: "text" as const, text: "Not in tmux or WezTerm; skipped terminal rename." }],
					details: { skipped: true },
				};
			}

			const label = normalizeLabel(params.label);
			if (target === "tmux") {
				const tmuxArgs = tmuxTargetArgs();
				const result = await pi.exec(
					"tmux",
					[
						"set-window-option",
						...tmuxArgs,
						"automatic-rename",
						"off",
						";",
						"rename-window",
						...tmuxArgs,
						label,
					],
					{ signal, timeout: 5000 },
				);
				if (result.code !== 0) {
					throw new Error(result.stderr.trim() || `tmux exited with code ${result.code}`);
				}
				return {
					content: [{ type: "text" as const, text: `Renamed tmux window to: ${label}` }],
					details: { label, target },
				};
			}

			const result = await pi.exec(
				"wezterm",
				["cli", "set-tab-title", "--pane-id", process.env.WEZTERM_PANE!, label],
				{ signal, timeout: 5000 },
			);
			if (result.code !== 0) {
				throw new Error(result.stderr.trim() || `wezterm exited with code ${result.code}`);
			}
			return {
				content: [{ type: "text" as const, text: `Renamed WezTerm tab to: ${label}` }],
				details: { label, target },
			};
		},
	});

	pi.on("before_agent_start", (event) => {
		if (!terminalTarget() || !pi.getActiveTools().includes(TOOL_NAME)) return;
		// Prefer the structured section so pi can diff it (and send no patch
		// when it is unchanged) instead of replacing the whole prompt.
		const sections = event.systemPromptOptions?.sections;
		if (sections) {
			sections.terminal_naming = TERMINAL_NAMING_SECTION;
			return;
		}
		// Fallback for hosts without systemPromptOptions: the appended text
		// is still identical on every turn, so the prompt does not change.
		return {
			systemPrompt: `${event.systemPrompt}\n\n## Terminal Naming\n\n${TERMINAL_NAMING_SECTION}`,
		};
	});
}

export const __testing = { normalizeLabel, terminalTarget };
