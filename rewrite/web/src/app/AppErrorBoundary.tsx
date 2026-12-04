import { Component, type ErrorInfo, type ReactNode } from "react";
import { PaperAccordion, PaperButton } from "@/shared/ui/paper";
import styles from "./AppErrorBoundary.module.css";

type BoundaryState = {
  failed: boolean;
  error: unknown;
  componentStack: string;
  copyStatus: string;
};

export class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { failed: false, error: null, componentStack: "", copyStatus: "" };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  componentDidCatch(_error: unknown, info: ErrorInfo) {
    if (import.meta.env.DEV) {
      this.setState({ componentStack: info.componentStack?.trim() ?? "" });
    }
  }

  render() {
    if (this.state.failed) {
      const error = this.state.error;
      const message =
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : typeof error === "string"
            ? error
            : "Неизвестная ошибка";
      const stack = error instanceof Error ? error.stack : undefined;
      const report = [message, stack, this.state.componentStack].filter(Boolean).join("\n\n");

      return (
        <main className={styles.root}>
          <div role="alert" className={styles.summary}>
            <h1>Не удалось открыть экран</h1>
            <p>При отображении экрана произошла ошибка. Попробуйте обновить страницу.</p>
          </div>
          <div className={styles.actions}>
            <PaperButton variant="primary" onClick={() => window.location.reload()}>
              Обновить страницу
            </PaperButton>
            {import.meta.env.DEV && (
              <PaperButton
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(report);
                    this.setState({ copyStatus: "Диагностика скопирована" });
                  } catch {
                    this.setState({
                      copyStatus: "Не удалось скопировать. Выделите текст вручную.",
                    });
                  }
                }}
              >
                Скопировать диагностику
              </PaperButton>
            )}
          </div>
          {import.meta.env.DEV && (
            <section className={styles.diagnostics} aria-label="Диагностика ошибки">
              <p className={styles.message}>{message}</p>
              <PaperAccordion
                items={[
                  {
                    value: "stack",
                    title: "Стек JavaScript",
                    content: <pre className={styles.stack}>{stack || "Стек недоступен"}</pre>,
                  },
                  {
                    value: "components",
                    title: "Стек компонентов React",
                    content: (
                      <pre className={styles.stack}>
                        {this.state.componentStack || "Стек недоступен"}
                      </pre>
                    ),
                  },
                ]}
              />
              <p role="status">{this.state.copyStatus}</p>
            </section>
          )}
        </main>
      );
    }
    return this.props.children;
  }
}
