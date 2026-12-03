import { Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { shutdownTracing } from './tracing-startup.js';

/** Flushes the buffered spans when the application stops. */
@Injectable()
export class TracingShutdown implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await shutdownTracing();
  }
}

@Module({ providers: [TracingShutdown] })
export class TracingModule {}
