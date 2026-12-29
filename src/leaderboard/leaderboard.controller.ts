import { BadRequestException, Controller, Get, Header, Headers } from '@nestjs/common';
import { idSchema } from '../common/id.js';
import { LeaderboardService, type Leaderboard } from './leaderboard.service.js';

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  // The answer depends on X-Player-Id: a cache in front of the service must not give it to another player.
  @Header('Cache-Control', 'no-store')
  @Get()
  getLeaderboard(@Headers('x-player-id') header?: string): Promise<Leaderboard> {
    if (header === undefined) {
      return this.leaderboard.getLeaderboard();
    }
    // Node.js reads headers as latin1, while clients send UTF-8.
    const playerId = idSchema.safeParse(Buffer.from(header, 'latin1').toString('utf8'));
    if (!playerId.success) {
      throw new BadRequestException(
        'X-Player-Id должен содержать от 1 до 128 символов в кодировке UTF-8',
      );
    }
    return this.leaderboard.getLeaderboard(playerId.data);
  }
}
