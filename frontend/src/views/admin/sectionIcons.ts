import {
  Activity, FileSpreadsheet, History, Inbox, LayoutDashboard, Plug, Rocket, Send, Settings, UserCog, UsersRound, type LucideIcon
} from 'lucide-react';
import type { AdminSection } from './types';

export const SECTION_ICONS: Record<AdminSection, LucideIcon> = {
  command: LayoutDashboard, health: Activity, accounts: UsersRound, campaigns: Send, leads: FileSpreadsheet,
  inbox: Inbox, users: UserCog, setup: Rocket, platforms: Plug, settings: Settings, activity: History
};

