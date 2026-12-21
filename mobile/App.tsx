import { colors } from './src/theme';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { isAcademicProfile, readApiBase } from './src/config';
import { createSessionApi } from './src/api';
import { createCredentialStorage } from './src/storage';
import { SessionStore } from './src/session';
import { ProductsScreen } from './src/ProductsScreen';
import { SalesScreen } from './src/SalesScreen';
import { AdministrationScreen } from './src/AdministrationScreen';

function Button({ title, onPress, disabled = false, secondary = false }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }}
    onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.button, secondary && styles.secondary, disabled && styles.disabled, pressed && styles.pressed]}>
    <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{title}</Text>
  </Pressable>;
}
function SessionScreen() {
  const [store] = useState(() => {
    try {
      const base = readApiBase(process.env.EXPO_PUBLIC_API_URL, __DEV__);
      return new SessionStore(createSessionApi(base), createCredentialStorage(base));
    } catch { return null; }
  });
  const state = useSyncExternalStore(store?.subscribe ?? (() => () => {}), store?.getSnapshot ?? (() => null));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [screen, setScreen] = useState<'account' | 'products' | 'sales' | 'expenses' | 'summary' | 'low'>('account');
  useEffect(() => {
    if (!store) return;
    void store.verify();
    const lifecycle = AppState.addEventListener('change', value => {
      if (value === 'active') void store.resume(); else store.background();
    });
    const blur = AppState.addEventListener('blur', store.background);
    const focus = AppState.addEventListener('focus', () => { void store.resume(); });
    return () => { lifecycle.remove(); blur.remove(); focus.remove(); store.dispose(); };
  }, [store]);
  useEffect(() => { if (state?.kind !== 'anonymous') setPassword(''); }, [state?.kind]);
  useEffect(() => { if (state?.kind === 'anonymous') setScreen('account'); }, [state?.kind]);
  const busy = state && ['checking', 'submitting', 'closing', 'hidden'].includes(state.kind);
  const login = () => { if (!store || busy) return; const submitted = password; setPassword(''); void store.login(username, submitted); };
  if (store && state?.kind === 'authenticated' && (screen === 'products' || screen === 'low' && state.user.role === 'ADMINISTRADOR')) return <ProductsScreen key={state.user.userId} session={store} user={state.user} initialLow={screen === 'low'}
    base={readApiBase(process.env.EXPO_PUBLIC_API_URL, __DEV__)} onBack={() => setScreen('account')} />;
  if (store && state?.kind === 'authenticated' && screen === 'sales') return <SalesScreen key={state.user.userId} session={store} user={state.user}
    base={readApiBase(process.env.EXPO_PUBLIC_API_URL, __DEV__)} onBack={() => setScreen('account')} />;
  if (store && state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && (screen === 'expenses' || screen === 'summary')) return <AdministrationScreen
    key={`${state.user.userId}-${screen}`} session={store} mode={screen} base={readApiBase(process.env.EXPO_PUBLIC_API_URL, __DEV__)}
    onBack={() => setScreen('account')} onLowStock={() => setScreen('low')} />;
  return <View style={styles.safe}>
    <KeyboardAvoidingView style={styles.flex} behavior="height">
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.brand}><View style={styles.mark}><Text style={styles.markText}>S</Text></View>
          <View><Text style={styles.brandName}>SGCI</Text><Text style={styles.caption}>Gestión comercial</Text></View></View>
        {!store || !state ? <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>Acceso sin configurar</Text>
          <Text style={styles.copy}>La dirección del servicio no es válida. Consultá al responsable de la configuración.</Text></View>
          : state.kind === 'authenticated' ? <>
            <Text style={styles.eyebrow}>TU CUENTA</Text><Text accessibilityRole="header" style={styles.heading}>Sesión verificada</Text>
            <View style={styles.card}><Text style={styles.name}>{state.user.displayName}</Text><Text style={styles.copy}>{state.user.username}</Text>
              <View style={styles.badge}><Text style={styles.badgeText}>{state.user.role === 'ADMINISTRADOR' ? 'Administrador' : 'Cajero'}</Text></View>
              <Text style={styles.copy}>Solo consulta.</Text>
              <Button title="Consultar productos" onPress={() => setScreen('products')} />
              <Button title="Consultar ventas" onPress={() => setScreen('sales')} />
              {state.user.role === 'ADMINISTRADOR' && <>
                <Button title="Consultar gastos" onPress={() => setScreen('expenses')} />
                <Button title="Consultar resumen" onPress={() => setScreen('summary')} />
              </>}
              <Button title="Verificar sesión" secondary onPress={() => { void store.verify(); }} />
              <Button title="Cerrar sesión" onPress={() => { void store.logout(); }} />
            </View>
          </> : <>
            <Text style={styles.eyebrow}>ACCESO AL SISTEMA</Text><Text accessibilityRole="header" style={styles.heading}>Iniciar sesión</Text>
            <View style={styles.card}>
              {busy ? <Text accessibilityLiveRegion="polite" style={styles.message}>{state.kind === 'submitting' ? 'Verificando credenciales…' : state.kind === 'closing' ? 'Cerrando sesión…' : 'Comprobando sesión…'}</Text>
                : state.kind === 'uncertain' ? <>
                  <Text accessibilityLiveRegion="assertive" style={[styles.message, { color: colors.warning }]}>{state.message}</Text>
                  <Button title={state.closing ? 'Reintentar cierre' : 'Verificar sesión'} onPress={() => { void (state.closing ? store.logout() : store.verify()); }} />
                  {!state.closing && <Button title="Cerrar sesión" secondary onPress={() => { void store.logout(); }} />}
                </> : <>
                  {state.kind === 'anonymous' && <Text accessibilityLiveRegion="polite" style={[styles.message, { color: colors.warning }]}>{state.message}</Text>}
                  <Text style={styles.label}>Usuario</Text>
                  <TextInput accessibilityLabel="Usuario" testID="username" value={username} onChangeText={setUsername}
                    autoCapitalize="none" autoCorrect={false} autoComplete="username" maxLength={64} style={styles.input} />
                  <Text style={styles.label}>Contraseña</Text>
                  <TextInput accessibilityLabel="Contraseña" testID="password" value={password} onChangeText={setPassword}
                    secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="current-password" returnKeyType="go" onSubmitEditing={login} style={styles.input} />
                  <Button title="Ingresar" disabled={!username || !password} onPress={login} />
                </>}
            </View>
          </>}
      </ScrollView>
    </KeyboardAvoidingView>
  </View>;
}
const academic = process.env.EXPO_PUBLIC_API_URL === 'https://sgci-academico.onrender.com/api';
function SyntheticEnvironment(){
  const [ready,setReady]=useState(false);
  const [error,setError]=useState(false);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    const timer=setTimeout(()=>abort.abort(),8000);
    setError(false);
    const verify=async()=>{
      const base=readApiBase(process.env.EXPO_PUBLIC_API_URL,__DEV__);
      if(!academic && !['127.0.0.1','10.0.2.2','localhost'].includes(new URL(base).hostname)) throw Error();
      const r=await fetch(base+(academic?'/fiscal/environment':'/demo/environment'),{signal:abort.signal,redirect:'error'});
      if(!r.ok) throw Error();
      const profile=await r.json();
      if(academic ? !isAcademicProfile(profile) : profile.environment!=='DEMOSTRACION_SINTETICA') throw Error();
      if(!abort.signal.aborted)setReady(true);
    };
    void verify().catch(()=>setError(true)).finally(()=>clearTimeout(timer));
    return ()=>{clearTimeout(timer);abort.abort();};
  },[attempt]);
  return <View style={styles.flex}>
    <View style={styles.environment}>
      <Text style={styles.environmentName}>{academic ? 'Ensayo académico' : 'DEMOSTRACIÓN'}</Text>
      <Text style={styles.environmentNote}>Datos sintéticos sin validez fiscal</Text>
    </View>
    {ready?<SessionScreen/>:error?<Button title={academic?'Reintentar conexión académica':'Reintentar conexión con la demo'} onPress={()=>retry(n=>n+1)}/>:<Text>Verificando el entorno…</Text>}</View>;
}
export default function App() {
  return <SafeAreaProvider><SafeAreaView style={styles.safe}>
    <StatusBar style="dark" />
    {academic || process.env.EXPO_PUBLIC_DEMO_UNIFICADA==='1'?<SyntheticEnvironment/>:<SessionScreen/>}
  </SafeAreaView></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  environment: { backgroundColor: colors.paper, borderBottomColor: colors.border, borderBottomWidth: 1,
    paddingHorizontal: 12, paddingVertical: 6, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 4 },
  environmentName: { color: colors.primary, fontWeight: '700', fontSize: 12, borderLeftWidth: 3, borderColor: colors.cyan, paddingLeft: 6 },
  environmentNote: { color: colors.muted, fontSize: 12 },
  flex: { flex: 1 }, safe: { flex: 1, backgroundColor: colors.canvas },
  page: { padding: 18, flexGrow: 1, gap: 10 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 },
  mark: { backgroundColor: colors.primary, borderColor: colors.cyan, borderWidth: 1, width: 44, height: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  markText: { borderBottomWidth: 2, borderBottomColor: colors.cyan, lineHeight: 29, color: colors.paper, fontSize: 28, fontWeight: '700' }, brandName: { color: colors.ink, fontWeight: '700', fontSize: 24 },
  caption: { color: colors.muted, fontSize: 12 }, eyebrow: { fontSize: 11, letterSpacing: 1.8, color: colors.primary, fontWeight: '700' },
  heading: { fontSize: 28, fontWeight: '700', color: colors.navy }, copy: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  card: { borderRadius: 12, backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 16 },
  name: { color: colors.ink, fontSize: 23, fontWeight: '600' }, badge: { alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, backgroundColor: colors.tint, borderRadius: 6 },
  badgeText: { color: colors.navy, fontWeight: '600' }, message: { color: colors.navy, backgroundColor: colors.tint, padding: 12, borderRadius: 6, fontSize: 14, lineHeight: 21 },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink, marginBottom: -4 },
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.input, borderRadius: 6, padding: 12, color: colors.ink, fontSize: 16 },
  button: { minHeight: 48, borderRadius: 8, padding: 11, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.paper, fontSize: 16, fontWeight: '600' }, secondary: { backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.primary },
  secondaryText: { color: colors.primary }, disabled: { backgroundColor: colors.muted }, pressed: { opacity: 0.8 },
});
