import {
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  TransactionConfirmationStrategy,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js';
import 'dotenv/config';
import { raydiumPoolInfo, RaydiumSwapConfig } from './lib/interfaces';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import {
  Connection,
  PublicKey,
  Keypair,
  TransactionMessage,
} from '@solana/web3.js';
import {
  Liquidity,
  LiquidityPoolKeys,
  jsonInfo2PoolKeys,
  LiquidityPoolJsonInfo,
  TokenAccount,
  Token,
  TokenAmount,
  TOKEN_PROGRAM_ID,
  Percent,
  SPL_ACCOUNT_LAYOUT,
  LIQUIDITY_STATE_LAYOUT_V4,
  Market,
  MARKET_STATE_LAYOUT_V3,
  LiquidityPoolKeysV4,
} from '@raydium-io/raydium-sdk';
import { Wallet } from '@coral-xyz/anchor';
import bs58 from 'bs58';
import {
  createTransferInstruction,
  getAssociatedTokenAddress,
  getMint,
  getOrCreateAssociatedTokenAccount,
} from '@solana/spl-token';

import * as lockfile from 'proper-lockfile';
import { RaydiumV2, SwapCompute } from './v2/config';
import { NATIVE_MINT } from '@solana/spl-token';
import { API_URLS, SOLMint, TxVersion } from '@raydium-io/raydium-sdk-v2';
import { Blockchains, SolanaTxResponse } from './dto/dto';

export class RaydiumUtils {
  private URL: string;
  private BACK_UP_PATH: string;
  private FILE_PATH: string;
  private INTERVAL: number;
  constructor() {
    this.URL = 'https://api.raydium.io/v2/sdk/liquidity/mainnet.json';
    this.FILE_PATH = path.join(__dirname, 'mainnet.json');
    this.BACK_UP_PATH = path.join(__dirname, 'mainnet-backup.json');
    this.INTERVAL = 1800000; //* In milliseconds e.g 10min => 600000, 20min=>1200000
  }

  async isInitPoolsFile(): Promise<boolean> {
    if (fs.existsSync(this.FILE_PATH)) {
      console.log('Pool data file found');
      return true;
    } else {
      console.log('Pool data file not found');
      return false;
    }
  }

  async fetchAndWriteJson(): Promise<void> {
    console.log('Creating Raydium Liquidity pool file');
    const isExists = fs.existsSync(this.FILE_PATH);
    const backExists = fs.existsSync(this.BACK_UP_PATH);

    try {
      if (isExists && backExists) {
        await lockfile.lock(this.FILE_PATH);
        await lockfile.lock(this.BACK_UP_PATH);
        await fs.copyFileSync(this.FILE_PATH, this.BACK_UP_PATH);
        await lockfile.unlock(this.BACK_UP_PATH);
      } else if (isExists && !backExists) {
        await lockfile.lock(this.FILE_PATH);
        await fs.copyFileSync(this.FILE_PATH, this.BACK_UP_PATH);
      }
      const response = await axios.get(this.URL, { responseType: 'stream' });
      const writer = fs.createWriteStream(this.FILE_PATH);
      response.data.pipe(writer);
      await new Promise<void>((resolve, reject) => {
        writer.on('finish', () => {
          console.log(
            `Data fetched and written to ${this.FILE_PATH} successfully.`,
          );
          resolve();
        });

        writer.on('error', (err) => {
          console.error(`Error writing to file: ${err}`);
          reject(err);
        });
      });
    } catch (error) {
      console.error(`An error occurred: ${error}`);
    } finally {
      if (isExists) {
        await lockfile.unlock(this.FILE_PATH);
      }
    }
  }

  async readJson(): Promise<any> {
    console.log('Reading Liquidity pool cache');
    let preferredPath;
    const isLocked = await lockfile.check(this.FILE_PATH);
    if (isLocked) {
      preferredPath = this.BACK_UP_PATH;
    } else {
      preferredPath = this.FILE_PATH;
    }
    try {
      if (!fs.existsSync(preferredPath)) {
        throw new Error(`The file ${preferredPath} does not exist.`);
      }
      await lockfile.lock(preferredPath);
      const data = fs.readFileSync(preferredPath, 'utf-8');
      console.log('Read Liquidity pool cache');
      return JSON.parse(data);
    } catch (error) {
      console.error(
        `Error reading JSON from the file ${preferredPath}: ${error}`,
      );
    } finally {
      await lockfile.unlock(this.FILE_PATH);
    }
  }

  async getLiquidityFileUrl() {
    return this.URL;
  }

  async setInterval(newInterval: number) {
    this.INTERVAL = newInterval;
  }
  async getInterval() {
    return this.INTERVAL;
  }
  async setFilePath(filePath: string) {
    this.FILE_PATH = filePath;
  }
  async getFilePath() {
    return this.FILE_PATH;
  }
}

export class RaydiumSwap {
  allPoolKeysJson: LiquidityPoolJsonInfo[];
  connection: Connection;
  wallet: Wallet;
  privateKey: string;
  private readonly solanaAddress: string;
  private raydium;
  private map;

  /**
   * Create a RaydiumSwap instance.
   * @param {string} RPC_URL - The RPC URL for connecting to the Solana blockchain.
   * @param {string} WALLET_PRIVATE_KEY - The private key of the wallet in base58 format.
   */
  constructor(RPC_URL: string, WALLET_PRIVATE_KEY: string) {
    this.connection = new Connection(RPC_URL, { commitment: 'confirmed' });
    this.wallet = new Wallet(
      Keypair.fromSecretKey(Uint8Array.from(bs58.decode(WALLET_PRIVATE_KEY))),
    );
    this.solanaAddress = Blockchains.solana.currencyAddress;
    this.privateKey = WALLET_PRIVATE_KEY;
  }

  /**
   * Loads all the pool keys available from a JSON configuration file.
   * @async
   * @returns {Promise<void>}
   */
  async setPoolKeys(liquidityFile: LiquidityPoolJsonInfo) {
    const liquidityJson = liquidityFile as unknown as {
      official: any;
      unOfficial: any;
    };
    const allPoolKeysJson = [
      ...(liquidityJson?.official ?? []),
      ...(liquidityJson?.unOfficial ?? []),
    ];
    this.allPoolKeysJson = allPoolKeysJson;
  }

  /**
   * Finds pool information for the given token pair.
   * @param {string} mintA - The mint address of the first token.
   * @param {string} mintB - The mint address of the second token.
   * @returns {LiquidityPoolKeys | null} The liquidity pool keys if found, otherwise null.
   */
  findPoolInfoForTokens(mintA: string, mintB: string) {
    const poolData = this.allPoolKeysJson.find(
      (i) =>
        (i.baseMint === mintA && i.quoteMint === mintB) ||
        (i.baseMint === mintB && i.quoteMint === mintA),
    );

    if (!poolData) return null;

    return jsonInfo2PoolKeys(poolData) as LiquidityPoolKeys;
  }

  /**
   * Retrieves token accounts owned by the wallet.
   * @async
   * @returns {Promise<TokenAccount[]>} An array of token accounts.
   */
  async getOwnerTokenAccounts() {
    const walletTokenAccount = await this.connection.getTokenAccountsByOwner(
      this.wallet.publicKey,
      {
        programId: TOKEN_PROGRAM_ID,
      },
    );

    return walletTokenAccount.value.map((i) => ({
      pubkey: i.pubkey,
      programId: i.account.owner,
      accountInfo: SPL_ACCOUNT_LAYOUT.decode(i.account.data),
    }));
  }

  /**
   * Builds a swap transaction.
   * @async
   * @param {string} toToken - The mint address of the token to receive.
   * @param {number} amount - The amount of the token to swap.
   * @param {LiquidityPoolKeys} poolKeys - The liquidity pool keys.
   * @param {number} [maxLamports=100000] - The maximum lamports to use for transaction fees.
   * @param {boolean} [useVersionedTransaction=true] - Whether to use a versioned transaction.
   * @param {'in' | 'out'} [fixedSide='in'] - The fixed side of the swap ('in' or 'out').
   * @returns {Promise<Transaction | VersionedTransaction>} The constructed swap transaction.
   */
  async getSwapTransaction(
    toToken: string,
    poolKeys: LiquidityPoolKeys,
    maxLamports,
    useVersionedTransaction = true,
    fixedSide: 'in' | 'out' = 'in',
    swapConfig: RaydiumSwapConfig,
  ): Promise<Transaction | VersionedTransaction> {
    let tradeAmount: number | undefined = swapConfig.tradeAmount;
    //* Calculate fees straight or else skip
    if (swapConfig.feeMint == this.solanaAddress) {
      const newTradeAmount = await this.computeSwapValues(
        swapConfig.feePercentage,
        swapConfig.tradeAmount,
        swapConfig.feeMint,
      );
      tradeAmount = newTradeAmount?.newTradeAmount;
    }
    const directionIn = poolKeys.quoteMint.toString() == toToken;
    const amountOutResult = await this.calcAmountOut(
      poolKeys,
      tradeAmount as number,
      directionIn,
      swapConfig.slippage,
    );

    console.error('amountOutResult', amountOutResult);

    if (!amountOutResult) {
      // Implement what ever exit stra
      console.error('Calculation result is null or undefined');
      return undefined as unknown as Transaction | VersionedTransaction;
    }

    const { minAmountOut, amountOut, amountIn } = amountOutResult;

    if (minAmountOut === undefined || minAmountOut === null) {
      console.error('No minAmountOut', minAmountOut);
    }

    if (amountOut === undefined || amountOut === null) {
      console.error('No amountOut', amountOut);
    }
    const userTokenAccounts = await this.getOwnerTokenAccounts();
    const swapTransaction = await Liquidity.makeSwapInstructionSimple({
      connection: this.connection,
      makeTxVersion: useVersionedTransaction ? 0 : 1,
      poolKeys: {
        ...poolKeys,
      },
      userKeys: {
        tokenAccounts: userTokenAccounts,
        owner: this.wallet.publicKey,
      },
      amountIn: amountIn,
      amountOut: minAmountOut ? minAmountOut : amountOut,
      fixedSide: fixedSide,
      config: {
        bypassAssociatedCheck: false,
      },
      computeBudgetConfig: {
        microLamports: maxLamports,
      },
    });
    const recentBlockhashForSwap = await this.connection.getLatestBlockhash();
    const instructions =
      swapTransaction.innerTransactions[0].instructions.filter(Boolean);

    //* Add fees instructions
    console.log('Creating Fees Add-on transaction');
    const fees_instructions = await this.computeFeesPaymentTX(
      swapConfig,
      poolKeys,
    );
    if (fees_instructions) {
      instructions.push(fees_instructions);
    }

    if (useVersionedTransaction) {
      const versionedTransaction = new VersionedTransaction(
        new TransactionMessage({
          payerKey: this.wallet.publicKey,
          recentBlockhash: recentBlockhashForSwap.blockhash,
          instructions: instructions,
        }).compileToV0Message(),
      );

      versionedTransaction.sign([this.wallet.payer]);
      return versionedTransaction;
    }

    const legacyTransaction = new Transaction({
      blockhash: recentBlockhashForSwap.blockhash,
      lastValidBlockHeight: recentBlockhashForSwap.lastValidBlockHeight,
      feePayer: this.wallet.publicKey,
    });
    legacyTransaction.add(...instructions);
    return legacyTransaction;
  }

  /**
   * Sends a legacy transaction.
   * @async
   * @param {Transaction} tx - The transaction to send.
   * @returns {Promise<string>} The transaction ID.
   */
  async sendLegacyTransaction(tx: Transaction, maxRetries?: number) {
    const txid = await this.connection.sendTransaction(
      tx,
      [this.wallet.payer],
      {
        skipPreflight: true,
        maxRetries: maxRetries,
      },
    );
    return txid;
  }

  /**
   * Sends a versioned transaction.
   * @async
   * @param {VersionedTransaction} tx - The versioned transaction to send.
   * @returns {Promise<string>} The transaction ID.
   */
  async sendVersionedTransaction(
    tx: VersionedTransaction,
    maxRetries?: number,
  ) {
    const txid = await this.connection.sendTransaction(tx, {
      skipPreflight: true,
      maxRetries: maxRetries,
    });
    return txid;
  }

  /**
   * Simulates a versioned transaction.
   * @async
   * @param {VersionedTransaction} tx - The versioned transaction to simulate.
   * @returns {Promise<any>} The simulation result.
   */
  async simulateLegacyTransaction(tx: Transaction) {
    const txid = await this.connection.simulateTransaction(tx, [
      this.wallet.payer,
    ]);

    return txid;
  }

  /**
   * Simulates a versioned transaction.
   * @async
   * @param {VersionedTransaction} tx - The versioned transaction to simulate.
   * @returns {Promise<any>} The simulation result.
   */
  async simulateVersionedTransaction(tx: VersionedTransaction) {
    const txid = await this.connection.simulateTransaction(tx);

    return txid;
  }

  /**
   * Gets a token account by owner and mint address.
   * @param {PublicKey} mint - The mint address of the token.
   * @returns {TokenAccount} The token account.
   */
  getTokenAccountByOwnerAndMint(mint: PublicKey) {
    return {
      programId: TOKEN_PROGRAM_ID,
      pubkey: PublicKey.default,
      accountInfo: {
        mint: mint,
        amount: 0,
      },
    } as unknown as TokenAccount;
  }

  /**
   * Calculates the amount out for a swap.
   * @async
   * @param {LiquidityPoolKeys} poolKeys - The liquidity pool keys.
   * @param {number} rawAmountIn - The raw amount of the input token.
   * @param {boolean} swapInDirection - The direction of the swap (true for in, false for out).
   * @returns {Promise<Object>} The swap calculation result.
   */
  async calcAmountOut(
    poolKeys: LiquidityPoolKeys,
    rawAmountIn: number,
    swapInDirection: boolean,
    _slippagePercentage: number,
  ) {
    try {
      console.log('Swap Parameters:', {
        rawAmountIn,
        swapInDirection,
        slippagePercentage: _slippagePercentage,
        poolKeys: {
          baseMint: poolKeys.baseMint.toBase58(),
          quoteMint: poolKeys.quoteMint.toBase58(),
        },
      });

      const poolInfo = await Liquidity.fetchInfo({
        connection: this.connection,
        poolKeys,
      });

      if (!poolInfo) {
        throw new Error('Unable to fetch pool information');
      }

      // let currencyInMint = poolKeys.baseMint;
      // let currencyInDecimals = poolInfo.baseDecimals;
      // let currencyOutMint = poolKeys.quoteMint;
      // let currencyOutDecimals = poolInfo.quoteDecimals;

      // if (!swapInDirection) {
      //   currencyInMint = poolKeys.quoteMint;
      //   currencyInDecimals = poolInfo.quoteDecimals;
      //   currencyOutMint = poolKeys.baseMint;
      //   currencyOutDecimals = poolInfo.baseDecimals;
      // }

      // More robust liquidity and token selection logic
      let currencyInMint = swapInDirection
        ? poolKeys.baseMint
        : poolKeys.quoteMint;
      let currencyInDecimals = swapInDirection
        ? poolInfo.baseDecimals
        : poolInfo.quoteDecimals;
      let currencyOutMint = swapInDirection
        ? poolKeys.quoteMint
        : poolKeys.baseMint;
      let currencyOutDecimals = swapInDirection
        ? poolInfo.quoteDecimals
        : poolInfo.baseDecimals;

      const currencyIn = new Token(
        TOKEN_PROGRAM_ID,
        currencyInMint,
        currencyInDecimals,
      );

      const amountIn = new TokenAmount(currencyIn, rawAmountIn, false);
      const currencyOut = new Token(
        TOKEN_PROGRAM_ID,
        currencyOutMint,
        currencyOutDecimals,
      );

      let slippage;
      const slippagePercentage = _slippagePercentage ? _slippagePercentage : 10;
      slippage = new Percent(slippagePercentage, 100);

      const computeResult = await Liquidity.computeAmountOut({
        poolKeys,
        poolInfo,
        amountIn,
        currencyOut,
        slippage,
      });

      // Comprehensive result validation
      if (
        !computeResult ||
        !computeResult.amountOut ||
        !computeResult.minAmountOut
      ) {
        throw new Error('Failed to compute swap amount: Invalid results');
      }

      return {
        amountIn,
        ...computeResult,
      };
    } catch (error) {
      // console.log('Failed while calcAmountOut: ', error);
      console.error('Detailed calcAmountOut Error:', {
        message: error.message,
        reason: error.reason,
        code: error.code,
        stack: error.stack,
      });
    }
  }

  async computeSwapValues(
    percentageValue: number,
    amount: number,
    _tokenMintAddress: string,
  ) {
    try {
      const meta = {
        mint: _tokenMintAddress,
        initialAmount: amount,
        amount: amount,
        fees: 0,
      };

      let feeInDecimals;
      let percentage = (percentageValue / 100) * amount;
      let adjustedPercentage: number;

      if (_tokenMintAddress === this.solanaAddress) {
        feeInDecimals = Math.round(percentage * LAMPORTS_PER_SOL);
        adjustedPercentage = feeInDecimals / LAMPORTS_PER_SOL;
      } else {
        const tokenMintAddress = new PublicKey(_tokenMintAddress);
        const tokenMetadata = await getMint(this.connection, tokenMintAddress);
        feeInDecimals = Math.round(percentage * 10 ** tokenMetadata.decimals);
        adjustedPercentage = feeInDecimals / 10 ** tokenMetadata.decimals;
      }

      const amountMinusPercentage = amount - adjustedPercentage;
      meta.fees = feeInDecimals;
      meta.amount = amountMinusPercentage;
      console.log('Computing fees: ', meta);
      console.log(adjustedPercentage + amountMinusPercentage);

      return {
        newTradeAmount: amountMinusPercentage,
        feesInDecimals: feeInDecimals,
      };
    } catch (err) {
      console.log('computeSwapValues error', err);
    }
  }

  async computeFeesPaymentTX(
    swapConfig: RaydiumSwapConfig,
    poolInfo: LiquidityPoolKeys,
  ): Promise<TransactionInstruction | undefined> {
    const feeReceiver = new PublicKey(swapConfig.feeDestAddress);
    const feePercentage = swapConfig.feePercentage;
    let feeTransferInstruction: TransactionInstruction;
    //* If the inamount is SOL
    if (
      swapConfig.feeType == 'sol' &&
      swapConfig.feeMint == this.solanaAddress
    ) {
      const feeAmountInSOL = await this.computeSwapValues(
        feePercentage,
        swapConfig.tradeAmount,
        swapConfig.feeMint,
      );
      const feeAmountLamports = feeAmountInSOL?.feesInDecimals;
      feeTransferInstruction = SystemProgram.transfer({
        fromPubkey: new PublicKey(this.wallet.payer.publicKey),
        toPubkey: feeReceiver,
        lamports: feeAmountLamports,
      });

      //* If the in amount isn't SOL
    } else if (
      swapConfig.feeMint != this.solanaAddress &&
      swapConfig.feeType == 'token'
    ) {
      const directionIn =
        poolInfo.quoteMint.toString() == swapConfig.outMintAddress;
      const result = await this.calcAmountOut(
        poolInfo,
        swapConfig.tradeAmount,
        directionIn,
        swapConfig.slippage,
      );
      const minAmountOut = result?.minAmountOut;
      const output = await this.BNtoDecimal(minAmountOut as TokenAmount);
      swapConfig.feeMint = this.solanaAddress;
      console.log('SOL: ', output);
      const feeAmountInSOL = await this.computeSwapValues(
        feePercentage,
        output,
        this.solanaAddress,
      );
      const feeAmountLamports = feeAmountInSOL?.feesInDecimals;
      let feeTransferInstruction = SystemProgram.transfer({
        fromPubkey: new PublicKey(this.wallet.payer.publicKey),
        toPubkey: feeReceiver,
        lamports: feeAmountLamports,
      });

      // Return the correct feeTransferInstruction depending on the branch
      return feeTransferInstruction;
    }
    // If neither condition matched, return undefined
    return undefined;
  }

  async createPoolMap(liquidityFile: LiquidityPoolJsonInfo) {
    const liquidityJson = liquidityFile as unknown as {
      official: any;
      unOfficial: any;
    };
    const allPoolKeysJson = [
      ...(liquidityJson?.official ?? []),
      ...(liquidityJson?.unOfficial ?? []),
    ];
    this.allPoolKeysJson = allPoolKeysJson;
    this.map = new Map();
    allPoolKeysJson.forEach((pool) => {
      const keyA = `${pool.baseMint}_${pool.quoteMint}`;
      const keyB = `${pool.quoteMint}_${pool.baseMint}`;
      this.map.set(keyA, pool);
      this.map.set(keyB, pool);
    });

    return this.map;
  }

  async getPoolInfo(_poolId: string): Promise<LiquidityPoolKeysV4> {
    const poolId = new PublicKey(_poolId);
    const connection = this.connection;
    const info = await connection.getAccountInfo(poolId);
    // console.log("Info: ", LIQUIDITY_STATE_LAYOUT_V4.decode(info.data))
    if (!info) {
      throw new Error('No Pool Info');
    }

    let amAccountData = {
      id: poolId,
      programId: info.owner,
      ...LIQUIDITY_STATE_LAYOUT_V4.decode(info.data),
    };
    const marketProgramId = amAccountData.marketProgramId;
    const marketId = amAccountData.marketId;
    const allMarketInfo = await connection.getAccountInfo(marketId);
    if (!allMarketInfo) {
      throw new Error('No Pool Info');
    }

    const itemMarketInfo = MARKET_STATE_LAYOUT_V3.decode(allMarketInfo.data);
    const marketAuthority = Market.getAssociatedAuthority({
      programId: marketProgramId,
      marketId: marketId,
    }).publicKey;
    const marketInfo = {
      marketProgramId: marketProgramId.toString(),
      marketId: amAccountData.marketId.toString(),
      marketAuthority: marketAuthority.toString(),
      marketBaseVault: itemMarketInfo.baseVault.toString(),
      marketQuoteVault: itemMarketInfo.quoteVault.toString(),
      marketBids: itemMarketInfo.bids.toString(),
      marketAsks: itemMarketInfo.asks.toString(),
      marketEventQueue: itemMarketInfo.eventQueue.toString(),
    };
    const liquidityPoolKeys: LiquidityPoolJsonInfo = {
      id: amAccountData.id.toString(),
      baseMint: amAccountData.baseMint.toString(),
      quoteMint: amAccountData.quoteMint.toString(),
      lpMint: amAccountData.lpMint.toString(),
      baseDecimals: amAccountData.baseDecimal.toNumber(),
      quoteDecimals: amAccountData.quoteDecimal.toNumber(),
      lpDecimals: amAccountData.baseDecimal.toNumber(),
      version: 4,
      programId: amAccountData.programId.toString(),
      authority: Liquidity.getAssociatedAuthority({
        programId: amAccountData.programId,
      }).publicKey.toString(),
      openOrders: amAccountData.openOrders.toString(),
      targetOrders: amAccountData.targetOrders.toString(),
      baseVault: amAccountData.baseVault.toString(),
      quoteVault: amAccountData.quoteVault.toString(),
      withdrawQueue: amAccountData.withdrawQueue.toString(),
      lpVault: amAccountData.lpVault.toString(),
      marketVersion: 4,
      ...marketInfo,
    };
    const params = jsonInfo2PoolKeys(liquidityPoolKeys) as LiquidityPoolKeys;
    return params;
  }

  async BNtoDecimal(amount: TokenAmount) {
    const { numerator, denominator, currency } = amount;
    const num = numerator.toNumber();
    const denom = denominator.toNumber();
    return num / denom;
  }

  async swap(swapConfig: RaydiumSwapConfig): Promise<SolanaTxResponse> {
    console.log('Using Standard Raydium Route');
    try {
      // console.log('swap config: ', swapConfig)
      //* MAIN CODE STARTS HERE
      console.log(`Initiating Radium Swap`);
      console.log(`Raydium Swap initialized`);
      console.log(
        `Swapping ${swapConfig.tradeAmount} of ${swapConfig.inMintAddress} for ${swapConfig.outMintAddress}...`,
      );

      //* LOADING POOL KEYS
      console.log(`Setting pool keys`);
      if (!swapConfig.liquidityFile) {
        throw new Error('swapConfig.liquidityFile is undefined');
      }
      await this.setPoolKeys(swapConfig.liquidityFile);

      //* LOADING POOL INFO
      console.log(`Loading pool info`);
      const poolInfo = this.findPoolInfoForTokens(
        swapConfig.inMintAddress,
        swapConfig.outMintAddress,
      );
      console.log('Pool info: ', poolInfo);

      if (!poolInfo) {
        console.error('Pool info not found', Date.now());
        throw new Error('Pool info not found');
      } else {
        console.log('Found pool info', Date.now());
      }

      //*  CREATE SWAP TRANSACTION
      const newTradeAmount = await this.computeSwapValues(
        swapConfig.feePercentage,
        swapConfig.tradeAmount,
        swapConfig.feeMint,
      );
      const tx = await this.getSwapTransaction(
        swapConfig.outMintAddress,
        poolInfo,
        swapConfig.maxLamports,
        swapConfig.useVersionedTransaction,
        swapConfig.direction,
        swapConfig,
      );

      //* EXECUTE SWAP TRANSACTION
      console.log('Submitting Transaction');
      const latestBlockHash = await this.connection.getLatestBlockhash();
      const txid = swapConfig.useVersionedTransaction
        ? await this.sendVersionedTransaction(
            tx as VersionedTransaction,
            swapConfig.maxRetries,
          )
        : await this.sendLegacyTransaction(
            tx as Transaction,
            swapConfig.maxRetries,
          );

      //* CONFIRM SWAP TRANSACTION
      console.log(`Confirming TX: ${txid}`);

      //! Deprecated
      // const status = await this.connection.confirmTransaction(txid)

      //* Updated confirmation method
      const confirmationStrategy: TransactionConfirmationStrategy = {
        blockhash: latestBlockHash.blockhash,
        lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
        signature: txid,
      };
      console.log(`https://solscan.io/tx/${txid}`);
      const response: SolanaTxResponse = {
        txSignature: txid,
        confirmationStrategy: confirmationStrategy,
      };
      return response;
    } catch (error) {
      console.log('error: ', error);
      const response: SolanaTxResponse = {
        txSignature: undefined,
        confirmationStrategy: undefined,
      };
      return response;
    }
  }

  //Perfrom Swap Using Raydium V2
  async swapRouteV1(swapConfig: RaydiumSwapConfig): Promise<SolanaTxResponse> {
    const raydiumV2 = new RaydiumV2(this.connection);
    console.log('Using Fast Raydium Route', Date());
    try {
      console.log(
        `Swapping ${swapConfig.tradeAmount} of ${swapConfig.inMintAddress} for ${swapConfig.outMintAddress}...`,
      );

      const params: raydiumPoolInfo = {
        mint1: swapConfig.inMintAddress,
        mint2: swapConfig.outMintAddress,
        poolType: 'standard',
        poolSortField: 'liquidity',
        sortType: 'desc',
        pageSize: 10,
        page: 1,
      };
      const { data } = await axios.get(
        `https://api-v3.raydium.io/pools/info/mint`,
        { params: params },
      );
      let poolV3data;
      poolV3data = data?.data?.data[0];
      const poolId = poolV3data.id;
      const poolProgramID = poolV3data.programId;
      console.log('Pool ProgramId:', poolV3data.programId);
      console.log('PoolId: ', poolId);

      if (raydiumV2.isValidClmm(poolProgramID)) {
        //* Route to CLMM
        console.log('Pool is CLMM');
        const SolanaTxResponse = await raydiumV2.routeSwapCLMM(
          swapConfig,
          this.privateKey,
          poolId,
        );
        return SolanaTxResponse;
      } else if (raydiumV2.isValidCpmm(poolProgramID)) {
        //* Route to CPMM
        console.log('Pool is CPMM');
        const SolanaTxResponse = await raydiumV2.routeSwapCPMM(
          swapConfig,
          this.privateKey,
          poolId,
        );
        return SolanaTxResponse;
      } else {
        console.log('Pool is normal liquidity');
        const poolInfo = await this.getPoolInfo(poolV3data.id);
        //*  CREATE SWAP TRANSACTION
        console.log('Getting Transaction Instructions');
        const tx = await this.getSwapTransaction(
          swapConfig.outMintAddress,
          poolInfo,
          swapConfig.maxLamports,
          swapConfig.useVersionedTransaction,
          swapConfig.direction,
          swapConfig,
        );
        //* EXECUTE SWAP TRANSACTION
        console.log('Submitting Transaction');
        const latestBlockHash = await this.connection.getLatestBlockhash();
        const txid = swapConfig.useVersionedTransaction
          ? await this.sendVersionedTransaction(
              tx as VersionedTransaction,
              swapConfig.maxRetries,
            )
          : await this.sendLegacyTransaction(
              tx as Transaction,
              swapConfig.maxRetries,
            );

        console.log(Date());
        //* CONFIRM SWAP TRANSACTION
        const confirmationStrategy: TransactionConfirmationStrategy = {
          blockhash: latestBlockHash.blockhash,
          lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
          signature: txid,
        };
        console.log(`https://solscan.io/tx/${txid}`);
        const response: SolanaTxResponse = {
          txSignature: txid,
          confirmationStrategy: confirmationStrategy,
        };
        return response;
      }
    } catch (error) {
      console.log('error: ', error);
      const response: SolanaTxResponse = {
        txSignature: undefined,
        confirmationStrategy: undefined,
      };
      return response;
    }
  }


  //Perform Swap Using Raydium API
  async swapRouteAPI(swapConfig: RaydiumSwapConfig): Promise<SolanaTxResponse | undefined> {
    const raydiumV2 = new RaydiumV2(this.connection);
    console.log('Using Raydium API', new Date());
    console.log(swapConfig);

    const txVersion: string = 'V0'; // or LEGACY
    const isV0Tx = txVersion === 'V0';
    const [isInputSol, isOutputSol] = [swapConfig.inMintAddress === NATIVE_MINT.toBase58(), swapConfig.outMintAddress === NATIVE_MINT.toBase58()]

    try {
      const { tokenAccounts } = await raydiumV2.fetchTokenAccountData(
        this.privateKey,
      );
      const inputTokenAcc = tokenAccounts.find(
        (a) => a.mint.toBase58() === swapConfig.inMintAddress,
      )?.publicKey;
      const outputTokenAcc = tokenAccounts.find(
        (a) => a.mint.toBase58() === swapConfig.outMintAddress,
      )?.publicKey;
      if (!inputTokenAcc && !isInputSol) {
        console.error('do not have input token account');
        return;
      }

      // get statistical transaction fee from api
      /**
       * vh: very high
       * h: high
       * m: medium
       */
      const { data } = await axios.get<{
        id: string;
        success: boolean;
        data: { default: { vh: number; h: number; m: number } };
      }>(`${API_URLS.BASE_HOST}${API_URLS.PRIORITY_FEE}`);


      let swapAmountInDecimals: number = 0
      if(swapConfig.inMintAddress == this.solanaAddress){
        swapAmountInDecimals = swapConfig.tradeAmount * LAMPORTS_PER_SOL
      }else{
        const mintPublicKey = new PublicKey(swapConfig.inMintAddress);
        const mintInfo = await getMint(this.connection, mintPublicKey);
        swapAmountInDecimals = swapConfig.tradeAmount * 10 ** mintInfo.decimals
      }
      
      const { data: swapResponse } = await axios.get<SwapCompute>(
        `${
        API_URLS.SWAP_HOST
        }/compute/swap-base-in?inputMint=${swapConfig.inMintAddress}&outputMint=${swapConfig.outMintAddress}&amount=${swapAmountInDecimals}&slippageBps=${
          swapConfig.slippage * 100
        }&txVersion=${txVersion}`,
      );
      // console.log("Quote: ", swapResponse)

      const { data: swapTransactions } = await axios.post<{
        id: string;
        version: string;
        success: boolean;
        data: { transaction: string }[];
      }>(`${API_URLS.SWAP_HOST}/transaction/swap-base-in`, {
        computeUnitPriceMicroLamports: String(data.data.default.h),
        swapResponse,
        txVersion,
        wallet: this.wallet.publicKey.toBase58(),
        wrapSol: isInputSol,
        unwrapSol: isOutputSol, // true means output mint receive sol, false means output mint received wsol
        inputAccount: isInputSol ? undefined : inputTokenAcc?.toBase58(),
        outputAccount: isOutputSol ? undefined : outputTokenAcc?.toBase58(),
      });
      // console.log("Swap TX: ", swapTransactions)

      const allTxBuf = swapTransactions.data.map((tx) =>
        Buffer.from(tx.transaction, 'base64'),
      );
      const allTransactions = allTxBuf.map((txBuf) =>
        isV0Tx
          ? VersionedTransaction.deserialize(txBuf)
          : Transaction.from(txBuf),
      );

      console.log(
        `Total ${allTransactions.length} transactions `,swapTransactions,
      );

      let idx = 0;
      if (!isV0Tx) {
        for (const tx of allTransactions) {
        const latestBlockHash = await this.connection.getLatestBlockhash();
          const txid = swapConfig.useVersionedTransaction
          ? await this.sendVersionedTransaction(
              tx as VersionedTransaction,
              swapConfig.maxRetries,
            )
          : await this.sendLegacyTransaction(
              tx as Transaction,
              swapConfig.maxRetries,
            );
          const confirmationStrategy: TransactionConfirmationStrategy = {
              blockhash: latestBlockHash.blockhash,
              lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
              signature: txid,
            };
            console.log(`https://solscan.io/tx/${txid}`);
          const response: SolanaTxResponse = {
              txSignature: txid,
              confirmationStrategy: confirmationStrategy,
            };
            return response;
        }
      } else {
        const latestBlockHash = await this.connection.getLatestBlockhash();
        for (const tx of allTransactions) {
          idx++;
          const transaction = tx as VersionedTransaction;
          transaction.sign([this.wallet.payer]);
          const txId = await this.connection.sendTransaction(
            tx as VersionedTransaction,
            { skipPreflight: true },
          );
          const { lastValidBlockHeight, blockhash } =
            await this.connection.getLatestBlockhash({
              commitment: 'finalized',
            });
          console.log(`https://solscan.io/tx/${txId}`); 
          const confirmationStrategy: TransactionConfirmationStrategy = {
            blockhash: latestBlockHash.blockhash,
            lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
            signature: txId,
          };
          const response: SolanaTxResponse = {
            txSignature: txId,
            confirmationStrategy: confirmationStrategy,
          };
          return response;
        }
      }

    } catch (error) {
      console.log('error: ', error);
      const response: SolanaTxResponse = {
        txSignature: undefined,
        confirmationStrategy: undefined,
      };
      return response;
    }
  }
}
