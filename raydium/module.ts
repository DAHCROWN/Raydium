import { Module } from '@nestjs/common';
import { RaydiumExchangeService } from './service';
import { IExchange } from 'src/domain/exchange/services';

@Module({
  imports: [],
  providers: [
    RaydiumExchangeService,
    {
      provide: IExchange,
      useClass: RaydiumExchangeService,
    },
    RaydiumExchangeService,
  ],
  exports: [RaydiumExchangeService],
})
export class RaydiumExchangeServiceModule {}
