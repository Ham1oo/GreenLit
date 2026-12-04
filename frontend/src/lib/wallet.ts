import { BrowserProvider, Contract, getAddress, isError, type Eip1193Provider } from "ethers";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, deploymentKey, type Deployment } from "./api";

type Injected = Eip1193Provider & {
  on(event: string, listener: () => void): void;
  removeListener(event: string, listener: () => void): void;
};
declare global { interface Window { ethereum?: Injected } }

export function message(error: unknown): string {
  if (isError(error, "ACTION_REJECTED") || (error as {code?: number})?.code === 4001) {
    return "Отклонено в кошельке.";
  }
  if (isError(error, "INSUFFICIENT_FUNDS")) return "Недостаточно ETH для суммы операции и комиссии сети.";
  if (isError(error, "CALL_EXCEPTION")) return "Контракт отклонил действие: " + (error.reason ?? error.shortMessage) + ". Обновите состояние кампании.";
  if (isError(error, "NETWORK_ERROR") || isError(error, "SERVER_ERROR") || isError(error, "TIMEOUT")) {
    return "Нет ответа RPC кошелька. Проверьте соединение. Статус выплаты проверяйте по квитанции и истории контракта.";
  }
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}

type Session = { address: string; chainId: number; expiresAt: number };

function post<T>(path: string, body = {}) {
  return api<T>("auth/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function useWallet() {
  const [injected, setInjected] = useState<Injected | undefined>(() => window.ethereum);
  const [wallet, setWallet] = useState({ address: "", chainId: 0 });
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [walletRevision, refreshWallet] = useState(0);
  const [session, setSession] = useState<Session>();
  const sessionRead = useRef(0);
  const pending = useRef(false);
  const forgetSession = useCallback(() => {
    sessionRead.current++;
    setSession(undefined);
  }, []);

  useEffect(() => {
    async function restore() {
      if (pending.current) return;
      const read = ++sessionRead.current;
      try {
        const value = await api<Session>("auth/session");
        if (read === sessionRead.current) setSession(value);
      } catch (e) {
        if (read !== sessionRead.current) return;
        setSession(undefined);
        if (!(e instanceof ApiError && e.status === 401)) setError(message(e));
      }
    }
    void restore();
    window.addEventListener("focus", restore);
    return () => { sessionRead.current++; window.removeEventListener("focus", restore); };
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(forgetSession, Math.max(0, session.expiresAt * 1000 - Date.now()));
    return () => clearTimeout(timer);
  }, [session, forgetSession]);

  useEffect(() => {
    function announce(event: Event) {
      const { info, provider } = (event as CustomEvent).detail;
      if (info.rdns === "io.metamask") setInjected(provider);
    }
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", announce);
  }, []);

  useEffect(() => {
    if (!injected) return;
    let generation = 0;
    async function read() {
      const current = ++generation;
      setWallet({ address: "", chainId: 0 });
      try {
        const [accounts, chain] = await Promise.all([
          injected!.request({ method: "eth_accounts" }) as Promise<string[]>,
          injected!.request({ method: "eth_chainId" }) as Promise<string>,
        ]);
        if (generation === current) {
          setWallet({ address: accounts[0] ? getAddress(accounts[0]) : "", chainId: Number(BigInt(chain)) });
        }
      } catch (e) { if (generation === current) setError(message(e)); }
    }
    void read();
    injected.on("accountsChanged", read);
    injected.on("chainChanged", read);
    return () => {
      generation++;
      injected.removeListener("accountsChanged", read);
      injected.removeListener("chainChanged", read);
    };
  }, [injected, walletRevision]);

  async function connect() {
    if (!injected) { setError("Откройте страницу в браузере с расширением MetaMask."); return; }
    if (pending.current) return;
    pending.current = true;
    forgetSession();
    setConnecting(true);
    setError("");
    try {
      const [selected] = await injected.request({ method: "eth_requestAccounts" }) as string[];
      if (!selected) throw new Error("Выберите аккаунт в MetaMask.");
      const address = getAddress(selected);
      const readChain = async () => Number(BigInt(await injected.request({method: "eth_chainId"}) as string));
      const chainId = await readChain();
      refreshWallet(value => value + 1);
      const challenge = await post<{nonce: string; message: string}>("nonce", {address, chainId});
      const signer = await new BrowserProvider(injected).getSigner(address);
      const signature = await signer.signMessage(challenge.message);
      const [active] = await injected.request({method: "eth_accounts"}) as string[];
      if (!active || getAddress(active) !== address || await readChain() !== chainId) {
        throw new Error("Аккаунт или сеть изменились. Повторите вход.");
      }
      setSession(await post<Session>("verify", {nonce: challenge.nonce, signature}));
    } catch (e) { setError(message(e)); }
    finally { pending.current = false; setConnecting(false); }
  }

  async function logout() {
    if (pending.current) return;
    pending.current = true;
    sessionRead.current++;
    setConnecting(true);
    setError("");
    try {
      await post("logout");
      forgetSession();
    } catch (e) { setError(message(e)); }
    finally { pending.current = false; setConnecting(false); }
  }

  async function checkedSigner(expected: Deployment) {
    const dep = await api<Deployment>("deployment?deployment=" + encodeURIComponent(deploymentKey(expected)));
    if (!injected || !wallet.address) throw new Error("Подключите MetaMask.");
    if (dep.chainId !== expected.chainId || dep.address.toLowerCase() !== expected.address.toLowerCase() || dep.blockHash !== expected.blockHash) {
      throw new Error("Контракт обновился. Обновите ленту.");
    }
    const provider = new BrowserProvider(injected);
    if ((await provider.getNetwork()).chainId !== BigInt(dep.chainId)) {
      throw new Error(`Выберите в кошельке сеть с chain ID ${dep.chainId}.`);
    }
    const block = await provider.getBlock(dep.blockNumber);
    if (block?.hash !== dep.blockHash) throw new Error("RPC кошелька и API видят разные сети. Проверьте адрес RPC.");
    const [active] = await injected.request({ method: "eth_accounts" }) as string[];
    if (!active || getAddress(active) !== wallet.address) throw new Error("Аккаунт изменился. Повторите действие с выбранного адреса.");
    return provider.getSigner(wallet.address);
  }
  async function signedContract(dep: Deployment) {
    return new Contract(dep.address, dep.abi, await checkedSigner(dep));
  }
  const signedIn = session?.address === wallet.address && session?.chainId === wallet.chainId;
  return { ...wallet, signedIn, forgetSession, logout, error, connect, connecting, signedContract, checkedSigner };
}
