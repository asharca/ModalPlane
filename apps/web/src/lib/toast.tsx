import { createContext, type ReactNode, useContext } from "react";
import {
  AnimatedToastStack,
  type ToastInput,
  useAnimatedToastStack,
} from "@/components/motion/animated-toast-stack";

type ToastApi = {
  notify: (input: ToastInput) => string;
  success: (title: string, description?: string) => string;
  error: (title: string, description?: string) => string;
  info: (title: string, description?: string) => string;
  dismiss: (id: string) => void;
};

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { toasts, showToast, dismissToast } = useAnimatedToastStack({
    limit: 4,
    defaultDuration: 3600,
  });

  const api: ToastApi = {
    notify: showToast,
    success: (title, description) => showToast({ title, description, status: "success" }),
    error: (title, description) =>
      showToast({ title, description, status: "error", duration: 5000 }),
    info: (title, description) => showToast({ title, description, status: "info" }),
    dismiss: dismissToast,
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <AnimatedToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        position="bottom-right"
        maxVisible={4}
      />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
