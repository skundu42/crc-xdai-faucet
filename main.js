import {
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseUnits,
} from 'viem';
import { onWalletChange, sendTransactions } from '@aboutcircles/miniapp-sdk';

const HUB_ADDRESS = '0xc12C1E50ABB450d6205Ea2C3Fa861b3B834d13e8';
const FAUCET_ADDRESS = getAddress('0xbBD0173aafB8b52d6910DD3836dCFE85fc25CA8a');
const TOKEN_AVATAR_ADDRESS = getAddress('0xc19bc204eb1c1d5b3fe500e5e5dfabab625f286c');
const TOKEN_ID = BigInt(TOKEN_AVATAR_ADDRESS);
const RPC_URL = 'https://rpc.aboutcircles.com/';
const CAP = 10n ** 18n;
const PRICE = 10n ** 16n;

const faucetAbi = parseAbi([
  'function accountXDAIClaimed(address avatar) view returns (uint256)',
]);

const hubAbi = parseAbi([
  'function isHuman(address avatar) view returns (bool)',
  'function isTrusted(address truster, address trustee) view returns (bool)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
]);

const connectionBadgeEl = document.getElementById('connectionBadge');
const resultEl = document.getElementById('result');
const refreshBtn = document.getElementById('refreshBtn');
const claimBtn = document.getElementById('claimBtn');
const crcAmountInput = document.getElementById('crcAmount');
const recipientInput = document.getElementById('recipient');
const tokenAvatarValueEl = document.getElementById('tokenAvatarValue');

const faucetBalanceValueEl = document.getElementById('faucetBalanceValue');
const claimedValueEl = document.getElementById('claimedValue');
const remainingValueEl = document.getElementById('remainingValue');
const crcBalanceValueEl = document.getElementById('crcBalanceValue');
const estimateHintEl = document.getElementById('estimateHint');

let connectedAddress = null;
tokenAvatarValueEl.textContent = TOKEN_AVATAR_ADDRESS;

function getClient() {
  return createPublicClient({
    transport: http(RPC_URL),
  });
}

function showResult(type, text) {
  resultEl.className = `result ${type} show`;
  resultEl.innerHTML = text;
}

function setStatus() {
  if (connectedAddress) {
    connectionBadgeEl.className = 'connection-badge connected';
    connectionBadgeEl.textContent = 'Connected';
  } else {
    connectionBadgeEl.className = 'connection-badge disconnected';
    connectionBadgeEl.textContent = 'Not connected';
  }
  refreshBtn.disabled = !connectedAddress;
  claimBtn.disabled = !connectedAddress;
}

function decodeError(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  if (error.shortMessage) return error.shortMessage;
  if (error.message) return error.message;
  return String(error);
}

function updateEstimatedPayout() {
  const raw = crcAmountInput.value.trim();
  if (!raw || raw === '0') {
    estimateHintEl.textContent = 'Estimated payout: 0 xDAI';
    return;
  }

  try {
    const value = parseUnits(raw, 18);
    const amountOut = value * PRICE / CAP;
    estimateHintEl.textContent = `Estimated payout: ${formatAmount(amountOut)} xDAI`;
  } catch {
    estimateHintEl.textContent = 'Estimated payout: invalid CRC amount';
  }
}

function formatAmount(amountWei, maxDecimals = 4) {
  const raw = formatEther(amountWei);
  const [whole, frac = ''] = raw.split('.');
  const trimmed = frac.slice(0, maxDecimals).replace(/0+$/, '');
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole;
}

async function refreshState() {
  refreshBtn.disabled = true;
  showResult('pending', 'Reading onchain status...');

  if (!connectedAddress) {
    try {
      const client = getClient();
      const faucetBalance = await client.getBalance({ address: FAUCET_ADDRESS });
      faucetBalanceValueEl.textContent = `${formatAmount(faucetBalance)} xDAI`;
    } catch (error) {
      faucetBalanceValueEl.textContent = '-';
      showResult('error', `Refresh failed: ${decodeError(error)}`);
      refreshBtn.disabled = true;
      return;
    }

    claimedValueEl.textContent = '-';
    remainingValueEl.textContent = '-';
    crcBalanceValueEl.textContent = '-';
    showResult('pending', 'Connect your wallet in the host app to load your claim status.');
    refreshBtn.disabled = true;
    return;
  }

  try {
    const client = getClient();

    const [faucetBalance, claimed] = await Promise.all([
      client.getBalance({ address: FAUCET_ADDRESS }),
      client.readContract({
        address: FAUCET_ADDRESS,
        abi: faucetAbi,
        functionName: 'accountXDAIClaimed',
        args: [connectedAddress],
      }),
    ]);

    faucetBalanceValueEl.textContent = `${formatAmount(faucetBalance)} xDAI`;
    claimedValueEl.textContent = `${formatAmount(claimed)} xDAI`;
    const remaining = claimed >= CAP ? 0n : CAP - claimed;
    remainingValueEl.textContent = `${formatAmount(remaining)} xDAI`;

    const balance = await client.readContract({
      address: HUB_ADDRESS,
      abi: hubAbi,
      functionName: 'balanceOf',
      args: [connectedAddress, TOKEN_ID],
    });
    crcBalanceValueEl.textContent = `${formatAmount(balance)} CRC`;

    showResult('success', 'Status refreshed.');
  } catch (error) {
    faucetBalanceValueEl.textContent = '-';
    showResult('error', `Refresh failed: ${decodeError(error)}`);
  } finally {
    refreshBtn.disabled = !connectedAddress;
  }
}

async function submitClaim() {
  if (!connectedAddress) {
    showResult('error', 'Connect a wallet in the host app first.');
    return;
  }

  const crcAmountRaw = crcAmountInput.value.trim();
  const recipientRaw = recipientInput.value.trim();

  let value;
  try {
    value = parseUnits(crcAmountRaw, 18);
    if (value <= 0n) throw new Error('Amount must be greater than 0.');
  } catch {
    showResult('error', 'Invalid CRC amount.');
    return;
  }

  let recipientData = '0x';
  if (recipientRaw) {
    if (!isAddress(recipientRaw)) {
      showResult('error', 'Recipient must be a valid address.');
      return;
    }
    recipientData = encodeAbiParameters([{ type: 'address' }], [getAddress(recipientRaw)]);
  }

  claimBtn.disabled = true;
  showResult('pending', 'Requesting claim transaction approval...');

  try {
    const client = getClient();

    const [trusted, balance] = await Promise.all([
      client.readContract({
        address: HUB_ADDRESS,
        abi: hubAbi,
        functionName: 'isTrusted',
        args: [FAUCET_ADDRESS, TOKEN_AVATAR_ADDRESS],
      }),
      client.readContract({
        address: HUB_ADDRESS,
        abi: hubAbi,
        functionName: 'balanceOf',
        args: [connectedAddress, TOKEN_ID],
      }),
    ]);

    if (!trusted) {
      showResult('error', 'Selected token avatar is not trusted by this faucet.');
      return;
    }

    if (balance < value) {
      showResult(
        'error',
        `Insufficient CRC balance for this token. Available: ${formatAmount(balance)} CRC, requested: ${crcAmountRaw} CRC.`
      );
      return;
    }

    const data = encodeFunctionData({
      abi: hubAbi,
      functionName: 'safeTransferFrom',
      args: [connectedAddress, FAUCET_ADDRESS, TOKEN_ID, value, recipientData],
    });

    const hashes = await sendTransactions([
      { to: HUB_ADDRESS, data, value: '0' },
    ]);

    showResult(
      'success',
      `Claim transaction sent:<br>${hashes
        .map((hash) => `<a href="https://gnosisscan.io/tx/${hash}" target="_blank">${hash}</a>`)
        .join('<br>')}`
    );

    await refreshState();
  } catch (error) {
    showResult('error', `Claim failed: ${decodeError(error)}`);
  } finally {
    claimBtn.disabled = false;
  }
}

refreshBtn.addEventListener('click', refreshState);
claimBtn.addEventListener('click', submitClaim);
crcAmountInput.addEventListener('input', updateEstimatedPayout);

onWalletChange((address) => {
  try {
    connectedAddress = address ? getAddress(address) : null;
  } catch {
    connectedAddress = null;
  }
  setStatus();

  updateEstimatedPayout();
  refreshState();
});

updateEstimatedPayout();
refreshState();
