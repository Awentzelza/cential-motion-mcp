// src/motion/types.ts
//
// Minimal TypeScript shapes for the Motion API responses we touch. These
// describe the wire format from api.usemotion.com/v1, not our MCP tool
// schemas (those live in src/tools/*.ts). When a field is optional in
// Motion's responses we mark it optional here.
//
// We deliberately keep these narrow — adding fields is cheap, but a wrong
// type assertion that hides a missing field is expensive. If you need a
// field that's not here, add it.

export interface MotionWorkspace {
  id: string;
  name: string;
  type?: 'INDIVIDUAL' | 'TEAM' | string;
  teamId?: string;
  statuses?: MotionStatus[];
  labels?: MotionLabel[];
}

export interface MotionStatus {
  name: string;
  isDefaultStatus?: boolean;
  isResolvedStatus?: boolean;
}

export interface MotionLabel {
  name: string;
}

export interface MotionUser {
  id: string;
  name?: string;
  email?: string;
}

export interface MotionProject {
  id: string;
  name: string;
  description?: string;
  workspaceId?: string;
  status?: MotionStatus;
  createdTime?: string;
  updatedTime?: string;
}

export interface MotionTask {
  id: string;
  name: string;
  description?: string;
  duration?: number | 'NONE' | 'REMINDER';
  dueDate?: string;
  deadlineType?: 'HARD' | 'SOFT' | 'NONE';
  parentRecurringTaskId?: string;
  completed?: boolean;
  completedTime?: string;
  updatedTime?: string;
  createdTime?: string;
  startOn?: string;
  creator?: MotionUser;
  project?: MotionProject;
  workspace?: MotionWorkspace;
  status?: MotionStatus;
  priority?: 'ASAP' | 'HIGH' | 'MEDIUM' | 'LOW';
  labels?: MotionLabel[];
  assignees?: MotionUser[];
  scheduledStart?: string;
  scheduledEnd?: string;
  schedulingIssue?: boolean;
}

export interface MotionScheduleEntry {
  // The /schedules endpoint returns calendar items — exact shape varies
  // by account / Motion version. Keep it loose; tools surface the raw
  // JSON to the model anyway.
  [k: string]: unknown;
}

export type Priority = 'ASAP' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface ListResponse<T> {
  // Motion uses different envelope keys per resource. Cover the common
  // cases — our client normalises into a generic list shape upstream.
  tasks?: T[];
  projects?: T[];
  workspaces?: T[];
  meta?: { nextCursor?: string };
  nextCursor?: string;
}
