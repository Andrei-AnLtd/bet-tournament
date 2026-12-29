import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { configSchema } from './config.js';
import { CURRENCY_RATES, loadCurrencyRates } from './currency-rates.js';

@Global()
@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: true,
      validationSchema: configSchema,
    }),
  ],
  providers: [
    { provide: CURRENCY_RATES, useFactory: () => loadCurrencyRates() },
  ],
  exports: [CURRENCY_RATES],
})
export class ConfigModule {}
