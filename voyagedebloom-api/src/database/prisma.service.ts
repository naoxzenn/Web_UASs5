import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: Pool | null;
  private readonly hasDatabaseUrl: boolean;
  private readonly configService: ConfigService;

  constructor(configService: ConfigService) {
    const databaseUrl = configService.get<string>('databaseUrl');
    const hasUrl = Boolean(databaseUrl && databaseUrl.trim().length > 0);
    const pool = hasUrl
      ? new Pool({
          connectionString: databaseUrl,
        })
      : null;

    if (pool) {
      const adapter = new PrismaPg(pool);
      super({ adapter });
    } else {
      // Fallback dummy pool so PrismaClient can be instantiated in test/schema-only environments
      const fallbackPool = new Pool({
        connectionString: 'postgresql://postgres:postgres@localhost:5432/voyagedebloom',
      });
      super({ adapter: new PrismaPg(fallbackPool) });
    }

    this.configService = configService;
    this.pool = pool;
    this.hasDatabaseUrl = hasUrl;
  }

  async onModuleInit(): Promise<void> {
    if (!this.hasDatabaseUrl) {
      this.logger.warn(
        'DATABASE_URL is not configured; skipping initial database connection',
      );
      return;
    }

    try {
      await this.$connect();
      this.logger.log('Connected to PostgreSQL via Prisma');
    } catch (error) {
      this.logger.error(
        'Failed to connect to PostgreSQL on startup',
        error instanceof Error ? error.stack : String(error),
      );
      if (this.configService.get<string>('nodeEnv') === 'production') {
        throw error;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    if (this.pool) {
      await this.pool.end();
    }
  }

  async isHealthy(): Promise<boolean> {
    if (!this.hasDatabaseUrl) {
      return false;
    }
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
