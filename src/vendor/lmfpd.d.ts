// lmfpd-sdk 0.4.0（MIT，https://github.com/Ikaleio/dubias）的最小类型声明。
export interface Output { text: string; expected_count: number }
export interface Challenge { id: string; expected_count: number; prompt: string }
export interface Sample {
  state: 'complete' | 'truncated' | 'failed' | 'cancelled' | 'queued' | 'waiting' | 'streaming'
  text: string; raw_text: string; count: number; expected_count: number
  first_byte_ms: number | null; response_model: string | null; response_id: string | null; error: string | null
}
export interface AnalysisResult { model: string; display_name: string; family: string; family_name: string; score: number; probability: number | null }
export interface Analysis {
  decision: 'scored' | 'partial' | 'unscorable' | 'not_model'
  prediction: string; prediction_name: string
  results: AnalysisResult[]; probability: number | null; used_outputs: number
  evidence: { insufficient: boolean; label: string; reason: string }
}
export interface DetectConfig {
  baseUrl: string; apiKey: string; model: string
  api?: 'responses' | 'chat_completions' | 'messages'; effort?: string; stream?: boolean
  count?: number; parallel?: number; timeout?: number
}
export interface DetectResult { challenges: Challenge[]; samples: Sample[]; analysis: Analysis | null; error: string | null }
export declare class Detector {
  readonly builtAt: string
  analyze(outputs: Output[], options?: { strict?: boolean }): Analysis
  detect(config: DetectConfig, options?: { signal?: AbortSignal; onSample?: (index: number, sample: Sample) => void }): Promise<DetectResult>
}
export declare function loadDetector(options?: { source?: string | readonly string[]; cache?: string; ttl?: number }): Promise<Detector>
