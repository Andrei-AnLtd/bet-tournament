import { BadRequestException, Controller, Get, Headers } from '@nestjs/common';
import { LeaderboardService, type Leaderboard } from './leaderboard.service.js';

const MAX_PLAYER_ID_LENGTH = 128;

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  @Get()
  getLeaderboard(
    @Headers('x-player-id') playerId?: string,
  ): Promise<Leaderboard> {
    if (
      playerId !== undefined &&
      (!playerId || playerId.length > MAX_PLAYER_ID_LENGTH)
    ) {
      throw new BadRequestException(
        `X-Player-Id должен содержать от 1 до ${MAX_PLAYER_ID_LENGTH} символов`,
      );
    }
    return this.leaderboard.getLeaderboard(playerId);
  }
}
