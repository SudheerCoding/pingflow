/**
 * Ping Flow — Onboarding Conversation
 *
 * Multi-step onboarding wizard using grammY conversations plugin.
 * Guides new users through initial setup.
 *
 * @module pingflow/conversations/onboarding
 */

import type { Conversation } from "@grammyjs/conversations";
import type { PingFlowContext } from "../types.js";

export async function onboardingConversation(
  conversation: Conversation<PingFlowContext>,
  ctx: PingFlowContext,
): Promise<void> {
  // Step 1: Welcome
  await ctx.reply(
    "🎉 *Welcome to Ping Flow!*\n\n" +
      "I'm your AI assistant. I can:\n" +
      "• Chat about anything (powered by Claude)\n" +
      "• Remember important facts about you\n" +
      "• Capture leads from conversations\n" +
      "• Track your usage and costs\n\n" +
      "What's your name?",
    { parse_mode: "Markdown" },
  );

  // Step 2: Get name
  const nameCtx = await conversation.wait();
  const name = nameCtx.message?.text?.trim();

  if (!name) {
    await ctx.reply("No worries! I'll use your Telegram name. Let's continue.");
  } else {
    await ctx.reply(`Nice to meet you, ${name}! 👋`);
  }

  // Step 3: Preferred thinking level
  await ctx.reply(
    "How detailed should my thinking be?\n\n" +
      "• *off* — Quick, direct answers\n" +
      "• *medium* — Balanced (recommended)\n" +
      "• *high* — Deep analysis\n\n" +
      "Type your preference, or just say 'medium':",
    { parse_mode: "Markdown" },
  );

  const thinkCtx = await conversation.wait();
  const thinkLevel = thinkCtx.message?.text?.trim().toLowerCase() ?? "medium";
  const validLevels = ["off", "low", "medium", "high", "xhigh"];
  const resolvedLevel = validLevels.includes(thinkLevel) ? thinkLevel : "medium";

  await ctx.reply(
    `✅ Thinking level set to: *${resolvedLevel}*\n\n` +
      "You're all set! Just send me a message anytime to chat.\n" +
      "Use /help to see all available commands.",
    { parse_mode: "Markdown" },
  );
}
