import { LiquidityPoolJsonInfo } from "@raydium-io/raydium-sdk";

export interface RaydiumSwapConfig{
    executeSwap: boolean,
    useVersionedTransaction: boolean,
    tradeAmount: number,
    inMintAddress: string,
    outMintAddress: string,
    maxLamports: number,
    direction: 'in' | 'out',
    liquidityFile?: LiquidityPoolJsonInfo,
    maxRetries: number | 5,
    feeDestAddress: string,
    feeMint: string,
    feePercentage: number,
    slippage: number,
    feeType: 'sol' | 'token'
  }

  export interface raydiumPoolInfo {
    mint1: string,
    mint2: string,
    poolType: 'all' | 'concentrated' | 'standard' | 'allFarm' | 'concentratedFarm' | 'standardFarm',
    poolSortField: 'default' | 'liquidity',
    sortType: 'desc' | 'asc',
    pageSize: number,
    page: number
    
  }