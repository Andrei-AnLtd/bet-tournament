export const BETS_EXCHANGE = 'bets';
export const BETS_QUEUE = 'tournament.bet-events';

/** Events that could not be processed end up here. */
export const DEAD_LETTER_EXCHANGE = 'tournament.dead-letter';
export const DEAD_LETTER_QUEUE = 'tournament.bet-events.dead-letter';
