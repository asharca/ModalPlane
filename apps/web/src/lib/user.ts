import type { CurrentUserSnapshot } from "@modalplane/core/types";
import { createContext, useContext } from "react";

export const UserContext = createContext<CurrentUserSnapshot | null>(null);

export function useUser(): CurrentUserSnapshot {
  const value = useContext(UserContext);
  if (!value) throw new Error("UserContext missing");
  return value;
}
