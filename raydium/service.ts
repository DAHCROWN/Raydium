import { RaydiumSwapConfig } from "./lib/interfaces";
import { RaydiumSwap, RaydiumUtils } from "./helpers";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
	BuyRequestDTO,
	BuyResponseDTO,
	SellRequestDTO,
	SellResponseDTO,
} from "./dto/dto";

export class RaydiumExchangeService {
	private swapUtils: RaydiumUtils;
	private readonly solanaRPC: string;
	private readonly feeAddress: string;
	private defaultSwapFees: number;

	constructor() {
		//e.g 0.05 SOL
		this.defaultSwapFees = 0.05 * LAMPORTS_PER_SOL;
		this.swapUtils = new RaydiumUtils();
		this.solanaRPC = "";
		this.feeAddress = "raydiumTaxAccount";
	}

	async Buy(data: BuyRequestDTO): Promise<boolean> {
		if (data.amount <= 0) {
			throw new Error("Amount is too small ot initiate transaction");
		}
		try {
			console.log("Received Raydium Buy Trade:", data);
			const raydiumSwap = new RaydiumSwap(this.solanaRPC, data.userPrivateKey);
			const swapConfig: RaydiumSwapConfig = {
				executeSwap: true,
				useVersionedTransaction: true,
				tradeAmount: data.amount,
				inMintAddress: data.inMintAddress,
				outMintAddress: data.outMintAddress,
				maxLamports:
					data.gasFeesInCurrency !== undefined
						? data.gasFeesInCurrency * LAMPORTS_PER_SOL
						: this.defaultSwapFees, // Micro lamports for priority fee
				direction: "in", // Swap direction: 'in' or 'out'
				maxRetries: 5,
				feeDestAddress: this.feeAddress,
				feeMint: data.inMintAddress,
				feePercentage: data.swapFeesPercentage,
				slippage: data.slippage,
				feeType: "sol",
			};

			// const txStatus = await raydiumSwap.swap(swapConfig)
			const txStatus = await raydiumSwap.swapRouteAPI(swapConfig);
			const response: BuyResponseDTO = {
				transactionId: txStatus?.txSignature,
				confirmationStrategy: txStatus?.confirmationStrategy,
				inTokenAddress: data.inMintAddress,
				inAmount: data.amount,
				outTokenAddress: data.outMintAddress,
			};
			return true;
		} catch (error) {
			console.log("Raydium Swap Failed: ", error.error);
			return false;
		}
	}

	async Sell(data: SellRequestDTO): Promise<boolean> {
		if (data.amount <= 0) {
			throw new Error("Amount is too small ot initiate transaction");
		}
		try {
			console.log("Received Raydium Sell Trade:", data);
			const raydiumSwap = new RaydiumSwap(this.solanaRPC, data.userPrivateKey);
			const swapConfig: RaydiumSwapConfig = {
				executeSwap: true,
				useVersionedTransaction: true,
				tradeAmount: data.amount,
				inMintAddress: data.inMintAddress,
				outMintAddress: data.outMintAddress,
				maxLamports:
					data.gasFeesInCurrency !== undefined
						? data.gasFeesInCurrency * LAMPORTS_PER_SOL
						: this.defaultSwapFees, // Micro lamports for priority fee
				direction: "in", // Swap direction: 'in' or 'out'
				maxRetries: 5,
				feeDestAddress: this.feeAddress,
				feeMint: data.inMintAddress,
				feePercentage: data.swapFeesPercentage,
				slippage: data.slippage,
				feeType: "token",
			};

			const txStatus = await raydiumSwap.swapRouteAPI(swapConfig);
			const response: SellResponseDTO = {
				transactionId: txStatus?.txSignature,
				confirmationStrategy: txStatus?.confirmationStrategy,
				inTokenAddress: data.inMintAddress,
				inAmount: data.amount,
				outTokenAddress: data.outMintAddress,
			};

			return true;
		} catch (error) {
			console.log("Raydium Swap Failed: ", error.error);
			return false;
		}
	}
}
