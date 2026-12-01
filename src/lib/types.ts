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
  /** "music" | "video" | "image" | "unknown" — what the session says it is. */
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

/* `supported` is false on a desktop monitor whose panel is driven over DDC:
   the notch reads no value and stops asking rather than reporting a level. */
export type BrightnessInfo = {
  level: number;
  supported: boolean;
};

export type DeviceInfo = {
  connected: boolean;
  name: string;
  percent: number;
};

export type LyricLine = {
  time: number;
  text: string;
};

export type Lyrics = {
  found: boolean;
  synced: LyricLine[];
  plain: string[];
  instrumental: boolean;
  source: string;
  /** The catalogue rate-limited or challenged the request, so a retry may help. */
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

export type InstallResult = {
  installed: string[];
  notes: string[];
  errors: string[];
};

export type AgentActivity = {
  session: AgentSession;
  kind: "start" | "working" | "waiting" | "done" | "error";
};
