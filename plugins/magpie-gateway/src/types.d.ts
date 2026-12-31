export type Input = Record<string, any>;
export type Result = Record<string, any>;
export interface CapabilityAdapter {
  confirmed: true;
  documentation: string;
  [operation: string]: any;
}
export interface Host {
  credentials?: { read(): Promise<unknown> };
  network?: {
    request(input: Input): Promise<{ status: number; body: string; headers?: Record<string, string> }>;
    stream?: {
      open(input: Input): Promise<{ handle: string; status: number; headers: Record<string, string>; url: string }>;
      read(handle: string): Promise<{ data: string; done: boolean }>;
      close(handle: string): Promise<unknown>;
    };
  };
  library?: CapabilityAdapter;
  memory?: CapabilityAdapter;
  fx?: { rate(): Promise<unknown> };
  providers?: { register(registration: Input): Promise<unknown>; unregister?(id: string): Promise<unknown>; list?(): Promise<unknown> };
}
declare global {
  const kettu: {
    call(name: string, ...args: any[]): Promise<any>;
    on(name: string, listener: (...args: any[]) => any): void;
  };
}
