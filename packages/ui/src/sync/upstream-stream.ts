export type UpstreamStream =
  | { kind: "space"; spaceId: string; status: "connected" | "disconnected" | "gap"; wasReady: boolean }
  | { kind: "node"; nodeId: string; status: "connected" | "disconnected" | "list" | "gap"; wasReady?: boolean | undefined }
