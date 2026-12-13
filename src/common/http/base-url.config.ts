import type { DynamicModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

/** Load the server environment, then normalize the public URL once. */
export async function loadServerConfig(): Promise<DynamicModule> {
  const config = await ConfigModule.forRoot({ isGlobal: true });
  const baseUrl = process.env['BASE_URL'];
  if (baseUrl !== undefined)
    process.env['BASE_URL'] = baseUrl.replace(/\/+$/, '');
  return config;
}
