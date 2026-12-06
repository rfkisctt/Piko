export type MediaInfo = {
  active: boolean;
  title: string;
  artist: string;
  album: string;
  source: string;
  playing: boolean;
  position: number;
  duration: number;
  artwork: string | null;
  canNext: boolean;
  canPrev: boolean;
  kind?: string;
};

export type BatteryInfo = {
  percent: number;
  charging: boolean;
  online: boolean;
};

export type AudioInfo = {
  volume: number;
  muted: boolean;
};

export type BrightnessInfo = {
  level: number;
  supported: boolean;
};

export type DeviceInfo = {
  connected: boolean;
  name: string;
  percent: number;
};

type LyricLine = {
  time: number;
  text: string;
};

export type Lyrics = {
  found: boolean;
  synced: LyricLine[];
  plain: string[];
  instrumental: boolean;
  source: string;
  blocked: boolean;
};

export type AgentStatus = "idle" | "working" | "waiting" | "done" | "error";

export type AgentSession = {
  id: string;
  agent: string;
  agentName: string;
  project: string;
  cwd: string;
  status: AgentStatus;
  verb: string;
  action: string;
  subject: string;
  detail: string;
  context: string;
  message: string;
  file?: string;
  code?: string;
  startedAt: number;
  updatedAt: number;
};

export type ShelfItem = {
  name: string;
  path: string;
  ext: string;
  isDir: boolean;
  size: number;
  thumbnail?: string;
};

export type ClipItem = {
  id: string;
  text: string;
  label: string;
  isPath: boolean;
  createdAt: number;
};

export type AppSnapshot = {
  media: MediaInfo;
  battery: BatteryInfo;
  device: DeviceInfo;
  agents: AgentSession[];
  shelf: ShelfItem[];
  clips: ClipItem[];
};


export type AgentActivity = {
  session: AgentSession;
  kind: "start" | "working" | "waiting" | "done" | "error";
};

export type AgentApproval = {
  id: string;
  agent: string;
  agentName: string;
  sessionId: string;
  project: string;
  cwd: string;
  tool: string;
  title: string;
  detail: string;
  code: string;
  risk: string;
  signature: string;
  createdAt: number;
  expiresAt: number;
};
