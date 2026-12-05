// App-wide Liquid Glass theme context (defaults to crisp Light Liquid Glass, toggleable to Dark).
import { createContext, useCallback, useContext, useLayoutEffect, useState, type ReactNode } from 'react';

export type UiTheme = 'light' | 'dark';

const STORAGE_KEY = 'pong:theme';

function readInitialTheme(): UiTheme {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Storage unavailable; keep default light theme.
  }
  return 'light';
}

export interface ThemeContextValue {
  readonly theme: UiTheme;
  readonly setTheme: (next: UiTheme) => void;
  readonly toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  setTheme: () => undefined,
  toggleTheme: () => undefined,
});

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const [theme, setThemeState] = useState<UiTheme>(() => {
    const initial = readInitialTheme();
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = initial;
    }
    return initial;
  });

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore private-mode storage errors.
    }
  }, [theme]);

  const setTheme = useCallback((next: UiTheme) => setThemeState(next), []);
  const toggleTheme = useCallback(() => setThemeState((t) => (t === 'light' ? 'dark' : 'light')), []);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

/** Opaque fill color required by liquid-gooey's feColorMatrix alpha threshold for each theme. */
export function liquidFillForTheme(theme: UiTheme): string {
  return theme === 'light' ? '#0f172a' : '#ffffff';
}
