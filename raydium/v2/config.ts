import { LiquidityPoolKeys, Raydium, TxVersion, parseTokenAccountResp } from '@raydium-io/raydium-sdk-v2'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TokenAmount, TransactionConfirmationStrategy, TransactionInstruction, clusterApiUrl } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getMint } from '@solana/spl-token'
import bs58 from 'bs58'
import { CREATE_CPMM_POOL_PROGRAM, DEV_CREATE_CPMM_POOL_PROGRAM, CLMM_PROGRAM_ID, DEVNET_PROGRAM_ID } from '@raydium-io/raydium-sdk-v2'
import {
  ApiV3PoolInfoConcentratedItem,
  ClmmKeys,
  ComputeClmmPoolInfo,
  PoolUtils,
  ReturnTypeFetchMultiplePoolTickArrays,
  RAYMint,
} from '@raydium-io/raydium-sdk-v2'
import * as BN from 'bn.js';
import { ApiV3PoolInfoStandardItemCpmm, CpmmKeys, CpmmRpcData, CurveCalculator } from '@raydium-io/raydium-sdk-v2'
import { NATIVE_MINT } from '@solana/spl-token'
import { RaydiumSwapConfig } from '../lib/interfaces'
import { SolanaTxResponse } from 'src/domain/exchange/dto'
import { Blockchains } from 'src/common/blockchains'
import { Wallet } from '@coral-xyz/anchor'


export interface SwapCompute {
  id: string
  success: true
  version: 'V0' | 'V1'
  openTime?: undefined
  msg: undefined
  data: {
    swapType: 'BaseIn' | 'BaseOut'
    inputMint: string
    inputAmount: string
    outputMint: string
    outputAmount: string
    otherAmountThreshold: string
    slippageBps: number
    priceImpactPct: number
    routePlan: {
      poolId: string
      inputMint: string
      outputMint: string
      feeMint: string
      feeRate: number
      feeAmount: string
    }[]
  }
}

export class RaydiumV2 {
  private readonly cluster;
  private readonly txVersion;
  private readonly connection;
  private readonly solanaAddress: string;

  constructor(rpcConnection: Connection) {
    this.connection = rpcConnection
    this.cluster = 'mainnet';
    this.txVersion = TxVersion.V0 // or TxVersion.LEGACY
    this.solanaAddress = Blockchains.solana.currencyAddress;
  }

  async initSdk(WALLET_PRIVATE_KEY: string, loadToken?: boolean) {
    const wallet = Keypair.fromSecretKey(bs58.decode(WALLET_PRIVATE_KEY))
    const raydium: Raydium = await Raydium.load({
      owner: wallet,
      connection: this.connection,
      cluster: this.cluster,
      disableFeatureCheck: true,
      disableLoadToken: loadToken ? loadToken : true,
      blockhashCommitment: 'finalized',
    })
    return raydium
  }

  async fetchTokenAccountData(WALLET_PRIVATE_KEY: string,) {
    const wallet = Keypair.fromSecretKey(bs58.decode(WALLET_PRIVATE_KEY))
    const solAccountResp = await this.connection.getAccountInfo(wallet.publicKey)
    const tokenAccountResp = await this.connection.getTokenAccountsByOwner(wallet.publicKey, { programId: TOKEN_PROGRAM_ID })
    const token2022Req = await this.connection.getTokenAccountsByOwner(wallet.publicKey, { programId: TOKEN_2022_PROGRAM_ID })
    const tokenAccountData = parseTokenAccountResp({
      owner: wallet.publicKey,
      solAccountResp,
      tokenAccountResp: {
        context: tokenAccountResp.context,
        value: [...tokenAccountResp.value, ...token2022Req.value],
      },
    })
    return tokenAccountData
  }


  async routeSwapCLMM(swapConfig: RaydiumSwapConfig, WALLET_PRIVATE_KEY: string, poolId: string) {
    try {

      console.log("Initialising Raydium V2")
      const raydium = await this.initSdk(WALLET_PRIVATE_KEY)
      console.log("Initialised Raydium V2")

      let poolInfo: ApiV3PoolInfoConcentratedItem
      const inputMint = RAYMint.toBase58()
      let poolKeys: ClmmKeys | undefined
      let clmmPoolInfo: ComputeClmmPoolInfo
      let tickCache: ReturnTypeFetchMultiplePoolTickArrays

      const inputAmount = new BN(swapConfig.tradeAmount)
      const slippage = this.onvertSlippageToDecimal(swapConfig.slippage)


      if (this.cluster === 'mainnet') {
        const data = await raydium.api.fetchPoolById({ ids: poolId })
        poolInfo = data[0] as ApiV3PoolInfoConcentratedItem
        if (!this.isValidClmm(poolInfo.programId)) throw new Error('target pool is not CLMM pool')
        clmmPoolInfo = await PoolUtils.fetchComputeClmmInfo({
          connection: raydium.connection,
          poolInfo,
        })
        tickCache = await PoolUtils.fetchMultiplePoolTickArrays({
          connection: raydium.connection,
          poolKeys: [clmmPoolInfo],
        })
      } else {
        const data = await raydium.clmm.getPoolInfoFromRpc(poolId)
        poolInfo = data.poolInfo
        poolKeys = data.poolKeys
        clmmPoolInfo = data.computePoolInfo
        tickCache = data.tickData
      }

      if (inputMint !== poolInfo.mintA.address && inputMint !== poolInfo.mintB.address)
        throw new Error('input mint does not match pool')

      const baseIn = inputMint === poolInfo.mintA.address

      const inTokenDecimals = 
      poolInfo.mintA.address === swapConfig.inMintAddress 
        ? poolInfo.mintA.decimals 
        : poolInfo.mintB.decimals;
    
      const amountInDecimals = swapConfig.tradeAmount * (10 ** inTokenDecimals)
      const amountInBN = new BN(amountInDecimals)

      const { minAmountOut, remainingAccounts } = await PoolUtils.computeAmountOutFormat({
        poolInfo: clmmPoolInfo,
        tickArrayCache: tickCache[poolId],
        amountIn: amountInBN,
        tokenOut: poolInfo[baseIn ? 'mintB' : 'mintA'],
        slippage: slippage,
        epochInfo: await raydium.fetchEpochInfo(),
      })

      const transaction = await raydium.clmm.swap({
        poolInfo,
        poolKeys,
        inputMint: poolInfo[baseIn ? 'mintA' : 'mintB'].address,
        amountIn: amountInBN,
        amountOutMin: minAmountOut.amount.raw,
        observationId: clmmPoolInfo.observationId,
        ownerInfo: {
          useSOLBalance: true, // if wish to use existed wsol token account, pass false
        },
        remainingAccounts,
        txVersion: this.txVersion,
        computeBudgetConfig: {
          units: 600000,
          microLamports: swapConfig.maxLamports? swapConfig.maxLamports: 10000000,
        },
      })
      const latestBlockHash = await this.connection.getLatestBlockhash();
      const txId = await transaction.execute({ sendAndConfirm: false })
      const confirmationStrategy: TransactionConfirmationStrategy = {
        blockhash: latestBlockHash.blockhash,
        lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
        signature: txId.txId,
      }
      const response: SolanaTxResponse = {
        txSignature: txId.txId,
        confirmationStrategy: confirmationStrategy
      }
      return response
    } catch (error) {
      console.log("CLMM Swap Error: ", error)

    }
  }

  async routeSwapCPMM(swapConfig: RaydiumSwapConfig, WALLET_PRIVATE_KEY: string, poolId: string) {
    try {
      console.log("Initialising Raydium V2")
      const raydium = await this.initSdk(WALLET_PRIVATE_KEY)
      console.log("Initialised Raydium V2")

      const inputAmount = new BN(swapConfig.tradeAmount)
      const inputMint = swapConfig.inMintAddress
      const slippage = this.onvertSlippageToDecimal(swapConfig.slippage)

      let poolInfo: ApiV3PoolInfoStandardItemCpmm
      let poolKeys: CpmmKeys | undefined
      let rpcData: CpmmRpcData

      if (raydium.cluster === 'mainnet') {
        const data = await raydium.api.fetchPoolById({ ids: poolId })
        poolInfo = data[0] as ApiV3PoolInfoStandardItemCpmm
        if (!this.isValidCpmm(poolInfo.programId)) throw new Error('target pool is not CPMM pool')
        rpcData = await raydium.cpmm.getRpcPoolInfo(poolInfo.id, true)
      } else {
        const data = await raydium.cpmm.getPoolInfoFromRpc(poolId)
        poolInfo = data.poolInfo
        poolKeys = data.poolKeys
        rpcData = data.rpcData
      }


      if (inputMint !== poolInfo.mintA.address && inputMint !== poolInfo.mintB.address)
        throw new Error('input mint does not match pool')

      const inTokenDecimals = 
      poolInfo.mintA.address === swapConfig.inMintAddress 
        ? poolInfo.mintA.decimals 
        : poolInfo.mintB.decimals;
        
      const baseIn = inputMint === poolInfo.mintA.address


      const amountInDecimals = swapConfig.tradeAmount * (10 ** inTokenDecimals)
      const amountInBN = new BN(amountInDecimals)
      const swapResult = CurveCalculator.swap(
        amountInBN,
        baseIn ? rpcData.baseReserve : rpcData.quoteReserve,
        baseIn ? rpcData.quoteReserve : rpcData.baseReserve,
        rpcData.configInfo!.tradeFeeRate
      )

      /**
       * swapResult.sourceAmountSwapped -> input amount
       * swapResult.destinationAmountSwapped -> output amount
       * swapResult.tradeFee -> this swap fee, charge input mint
       * const { execute } = await raydium.cpmm.swap({
        poolInfo,
        poolKeys,
      //   inputAmount,
        swapResult,
        slippage: 0.001, // range: 1 ~ 0.0001, means 100% ~ 0.01%
        baseIn,
        // optional: set up priority fee here
        // computeBudgetConfig: {
        //   units: 600000,
        //   microLamports: 10000000,
        // },
      })
       * const { txId } = await execute({ sendAndConfirm: false })
       */


      const transaction = await raydium.cpmm.swap({
        poolInfo,
        poolKeys,
        inputAmount: amountInBN,
        swapResult,
        slippage: slippage,
        baseIn,
        computeBudgetConfig: {
          units: 600000,
          microLamports: swapConfig.maxLamports? swapConfig.maxLamports: 10000000,
        },
      })
      const latestBlockHash = await this.connection.getLatestBlockhash();
      
      const txId = await transaction.execute({ sendAndConfirm: false })
      const confirmationStrategy: TransactionConfirmationStrategy = {
        blockhash: latestBlockHash.blockhash,
        lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
        signature: txId.txId,
      }
      const response: SolanaTxResponse = {
        txSignature: txId.txId,
        confirmationStrategy: confirmationStrategy
      }
      return response
    } catch (error) {
      console.log("CPMM Swap Error: ", error)
    }

  }


  onvertSlippageToDecimal(slippagePercent: number): number {
    if (slippagePercent <= 0 || slippagePercent > 100) {
      throw new Error("Slippage percentage must be between 0.0001% and 100%");
    }

    return slippagePercent / 100;
  }

  isValidCpmm(id: string): boolean {
    const VALID_PROGRAM_ID = new Set([CREATE_CPMM_POOL_PROGRAM.toBase58(), DEV_CREATE_CPMM_POOL_PROGRAM.toBase58()])
    return VALID_PROGRAM_ID.has(id)
  }
  isValidClmm(id: string): boolean {
    const VALID_PROGRAM_ID = new Set([CLMM_PROGRAM_ID.toBase58(), DEVNET_PROGRAM_ID.CLMM.toBase58()])
    return VALID_PROGRAM_ID.has(id)
  }
}
