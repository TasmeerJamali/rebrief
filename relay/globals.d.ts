declare const __PLANNER__: string;
declare const __VAULT__: string;
interface Window {
  rebriefStatus?: () => Promise<{ status: string }>;
}
