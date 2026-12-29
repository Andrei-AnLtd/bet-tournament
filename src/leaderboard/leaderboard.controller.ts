import { BadRequestException, Controller, Get, Headers } from '@nestjs/common';
import { idSchema } from '../common/id.js';
import { LeaderboardService, type Leaderboard } from './leaderboard.service.js';

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  @Get()
  getLeaderboard(@Headers('x-player-id') header?: string): Promise<Leaderboard> {
    if (header === undefined) {
      return this.leaderboard.getLeaderboard();
    }
    // Node.js читает заголовки как latin1, а клиенты отправляют UTF-8.
    const playerId = idSchema.safeParse(Buffer.from(header, 'latin1').toString('utf8'));
    if (!playerId.success) {
      throw new BadRequestException(
        'X-Player-Id должен содержать от 1 до 128 символов в кодировке UTF-8',
      );
    }
    return this.leaderboard.getLeaderboard(playerId.data);
  }
}
