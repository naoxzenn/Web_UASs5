import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private readonly hasDatabaseUrl: boolean;
  private readonly configService: ConfigService;

  constructor(configService: ConfigService) {
    const databaseUrl = configService.get<string>('databaseUrl');
    const hasUrl = Boolean(databaseUrl && databaseUrl.trim().length > 0);
    const connectionString = hasUrl
      ? (databaseUrl as string)
      : 'mysql://voyage_app@localhost:3306/voyage_de_bloom';

    const adapter = new PrismaMariaDb(connectionString);
    super({ adapter });

    this.configService = configService;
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
      this.logger.log('Connected to MySQL via Prisma');
    } catch (error) {
      this.logger.error(
        'Failed to connect to MySQL on startup',
        error instanceof Error ? error.stack : String(error),
      );
      if (this.configService.get<string>('nodeEnv') === 'production') {
        throw error;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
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
