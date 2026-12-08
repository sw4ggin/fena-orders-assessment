import type { INestApplication } from '@nestjs/common';
import { ApiExceptionFilter } from './infra/api-exception.filter';

/** Shared by main.ts and the integration tests, so tests run the same HTTP setup as production. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new ApiExceptionFilter());
}
