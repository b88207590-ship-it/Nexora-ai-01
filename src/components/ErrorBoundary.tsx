import React, { Component, type ReactNode } from 'react';
import { NexoraBrandMark } from './NexoraBrandMark';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    const raw = error?.message || 'An unexpected issue occurred.';
    // Keep NEXORA AI brand identity clean even on crash screens
    const scrubbed = raw.replace(/\b(gemini|google|openai|chatgpt|anthropic|claude)\b/gi, 'NEXORA AI');
    return { hasError: true, message: scrubbed.slice(0, 200) };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('NEXORA AI boundary error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="nexora-backdrop flex h-full w-full items-center justify-center p-6">
          <div className="nexora-glass-strong max-w-md rounded-3xl p-8 text-center">
            <div className="mx-auto mb-5 flex justify-center">
              <NexoraBrandMark size={48} />
            </div>
            <h1
              className="text-xl font-semibold tracking-tight text-[#F1DDE0]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              NEXORA AI hit an unexpected snag
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-[#D28B96]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="nexora-accent-button mt-6 min-h-[44px] px-6 rounded-xl text-sm font-semibold transition-all"
            >
              Reload NEXORA AI
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
