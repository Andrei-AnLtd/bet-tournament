import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { LEADERBOARD_DB } from '../database/database.module.js';

const TOP_SIZE = 100;

export interface LeaderboardEntry {
  position: number;
  playerId: string;
  points: number;
}

export interface Leaderboard {
  top: LeaderboardEntry[];
  /** The player from X-Player-Id. null if the header is missing. */
  player: (Omit<LeaderboardEntry, 'position'> & { position: number | null }) | null;
}

interface Row {
  position: string;
  player_id: string;
  points: string;
}

/** Leaderboard order: more points, then who reached them earlier, then playerId. */
@Injectable()
export class LeaderboardService {
  constructor(@InjectDataSource(LEADERBOARD_DB) private readonly dataSource: DataSource) {}

  async getLeaderboard(playerId?: string): Promise<Leaderboard> {
    // Both queries see the same database snapshot, so the player position always agrees with the top.
    return this.dataSource.transaction('REPEATABLE READ', async (tx) => {
      const top = await this.getTop(tx);
      if (playerId === undefined) {
        return { top, player: null };
      }
      const player = await this.getPlayer(tx, playerId);
      return { top, player: player ?? { position: null, playerId, points: 0 } };
    });
  }

  private async getTop(tx: EntityManager): Promise<LeaderboardEntry[]> {
    const rows: Row[] = await tx.query(
      `SELECT row_number() OVER (ORDER BY points DESC, reached_at, player_id) AS position,
              player_id, points
       FROM player_scores
       WHERE points > 0
       ORDER BY points DESC, reached_at, player_id
       LIMIT $1`,
      [TOP_SIZE],
    );
    return rows.map(toEntry);
  }

  /** The position is the number of players ranked higher plus one. */
  private async getPlayer(tx: EntityManager, playerId: string): Promise<LeaderboardEntry | null> {
    const [row]: Row[] = await tx.query(
      `SELECT me.player_id, me.points, 1 + (
         SELECT count(*) FROM player_scores AS other
         WHERE other.points > 0
           AND other.points >= me.points
           AND (other.points > me.points
             OR (other.reached_at, other.player_id) < (me.reached_at, me.player_id))
       ) AS position
       FROM player_scores AS me
       WHERE me.player_id = $1 AND me.points > 0`,
      [playerId],
    );
    return row ? toEntry(row) : null;
  }
}

// PostgreSQL returns bigint as a string. It fits into a number exactly: points per bet are limited.
function toEntry(row: Row): LeaderboardEntry {
  return {
    position: Number(row.position),
    playerId: row.player_id,
    points: Number(row.points),
  };
}
