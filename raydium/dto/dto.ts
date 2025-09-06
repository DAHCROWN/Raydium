//Raydium
export interface routeSwapDTO {
	privateKey: string;
	inputMintAddress: string;
	outputMintAddress: string;
}

// --- Added DTOs and Interfaces for self-containment ---

export interface BuyRequestDTO {
	amount: number;
	userPrivateKey: string;
	inMintAddress: string;
	outMintAddress: string;
	gasFeesInCurrency?: number;
	swapFeesPercentage: number;
	slippage: number;
}

export interface BuyResponseDTO {
	transactionId?: string;
	confirmationStrategy?: any;
	inTokenAddress?: string;
	inAmount?: number;
	outTokenAddress?: string;
}

export interface SellRequestDTO {
	amount: number;
	userPrivateKey: string;
	inMintAddress: string;
	outMintAddress: string;
	gasFeesInCurrency?: number;
	swapFeesPercentage: number;
	slippage: number;
}

export interface SellResponseDTO {
	transactionId?: string;
	confirmationStrategy?: any;
	inTokenAddress?: string;
	inAmount?: number;
	outTokenAddress?: string;
}

export interface SolanaTxResponse {
	txSignature?: string;
	confirmationStrategy?: any;
}


export const Blockchains = {
	solana: {
		currencyAddress: "",
		defaultGasFees: 0.000005, // Example value
	},
};
