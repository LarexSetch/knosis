import { Module } from '@nestjs/common';
import { AgeThreadService, THREAD_SERVICE } from './thread.service';
import { ThreadLlm } from './thread.llm';

@Module({
  providers: [ThreadLlm, { provide: THREAD_SERVICE, useClass: AgeThreadService }],
  exports: [THREAD_SERVICE],
})
export class ThreadModule {}
