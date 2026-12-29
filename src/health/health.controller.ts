import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

interface Health {
  database: boolean;
  rabbitmq: boolean;
}

/** Answers 200 only if bets can be processed. The leaderboard alone works even without RabbitMQ. */
@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly rabbit: AmqpConnection,
  ) {}

  @Get()
  async check(): Promise<Health> {
    const health: Health = {
      database: await this.isDatabaseAvailable(),
      rabbitmq: this.rabbit.connected && this.rabbit.consumerTags.length > 0,
    };
    if (!health.database || !health.rabbitmq) {
      throw new ServiceUnavailableException(health);
    }
    return health;
  }

  private async isDatabaseAvailable(): Promise<boolean> {
    try {
      await this.dataSource.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}
