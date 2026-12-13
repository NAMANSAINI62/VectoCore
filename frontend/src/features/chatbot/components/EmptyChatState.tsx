'use client';

import { Globe, Layers, Rocket, Sparkles, TrendingUp } from 'lucide-react';

const STARTER_PROMPTS = [
  {
    title: 'Live AI & LLM News',
    description: "Today's top AI releases, benchmarks, and industry updates",
    prompt: "What are today's top AI and LLM announcements, model releases, and industry updates?",
    icon: Globe,
  },
  {
    title: 'Global Markets & Tech',
    description: "Today's key tech, market, and macroeconomic headlines",
    prompt: "Summarize today's major global market, big-tech, and macroeconomic headlines.",
    icon: TrendingUp,
  },
  {
    title: 'Future Tech & Innovation',
    description: 'Robotics, quantum, space, and trending open-source tech',
    prompt:
      'What are the latest breakthroughs in robotics, quantum computing, space exploration, future transportation, and trending GitHub open-source frameworks or programming language updates?',
    icon: Rocket,
  },
  {
    title: 'Startup & Innovation Radar',
    description: 'Fresh startup ideas, market gaps, and business models',
    prompt:
      "Give me today's fresh, unique startup ideas and market-gap opportunities for everyday life and small businesses, each with Problem, Solution, Target Users, Business Model, and Growth Opportunity.",
    icon: Sparkles,
  },
] as const;

interface EmptyChatStateProps {
  onSelectPrompt: (prompt: string) => void;
}

export function EmptyChatState({ onSelectPrompt }: EmptyChatStateProps) {
  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center text-center">
      <div className="relative flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--card)] text-[var(--accent)] shadow-sm">
        <Sparkles className="h-5 w-5" />
      </div>
      <h2 className="mt-3 text-xl font-semibold tracking-tight text-[var(--foreground)] sm:text-2xl">
        What is on your mind?
      </h2>
      <div className="mt-6 grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
        {STARTER_PROMPTS.map((starter) => {
          const Icon = starter.icon;
          return (
            <button
              key={starter.title}
              type="button"
              onClick={() => onSelectPrompt(starter.prompt)}
              className="group flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-left transition-all hover:border-[var(--accent)]/50 hover:bg-[var(--muted)]/60 active:scale-[0.99] cursor-pointer"
            >
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                <Icon className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold text-[var(--foreground)] group-hover:text-[var(--accent)] transition-colors">
                  {starter.title}
                </span>
                <span className="mt-0.5 block text-[11.5px] leading-snug text-[var(--muted-foreground)] line-clamp-2">
                  {starter.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
