import { createContext, useContext } from "react";
export type CurrentUser = { id: string; name: string; email: string };
export const UserContext = createContext<CurrentUser | null>(null);
export function useUser() {
  const user = useContext(UserContext);
  if (!user) throw new Error("User context missing");
  return user;
}
