import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { readApiBase } from './src/config';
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
  return <SafeAreaView style={styles.safe}>
    <StatusBar style="dark" />
    <KeyboardAvoidingView style={styles.flex} behavior="height">
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.brand}><View style={styles.mark}><Text style={styles.markText}>S</Text></View>
          <View><Text style={styles.brandName}>SGCI</Text><Text style={styles.caption}>Gestión comercial · Mobile</Text></View></View>
        {!store || !state ? <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>Acceso sin configurar</Text>
          <Text style={styles.copy}>La dirección del servicio no es válida. Consultá al responsable de la configuración.</Text></View>
          : state.kind === 'authenticated' ? <>
            <Text style={styles.eyebrow}>TU CUENTA</Text><Text accessibilityRole="header" style={styles.heading}>Sesión verificada</Text>
            <View style={styles.card}><Text style={styles.name}>{state.user.displayName}</Text><Text style={styles.copy}>{state.user.username}</Text>
              <View style={styles.badge}><Text style={styles.badgeText}>{state.user.role === 'ADMINISTRADOR' ? 'Administrador' : 'Cajero'}</Text></View>
              <Text style={styles.copy}>Consultá productos, disponibilidad y ventas. Este canal permite consultar información, sin modificarla.</Text>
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
            <Text style={styles.copy}>Usá la misma cuenta que en la Web.</Text>
            <View style={styles.card}>
              {busy ? <Text accessibilityLiveRegion="polite" style={styles.message}>{state.kind === 'submitting' ? 'Verificando credenciales…' : state.kind === 'closing' ? 'Cerrando sesión…' : 'Comprobando sesión…'}</Text>
                : state.kind === 'uncertain' ? <>
                  <Text accessibilityLiveRegion="assertive" style={styles.message}>{state.message}</Text>
                  <Button title={state.closing ? 'Reintentar cierre' : 'Verificar sesión'} onPress={() => { void (state.closing ? store.logout() : store.verify()); }} />
                  {!state.closing && <Button title="Cerrar sesión" secondary onPress={() => { void store.logout(); }} />}
                </> : <>
                  {state.kind === 'anonymous' && <Text accessibilityLiveRegion="polite" style={styles.message}>{state.message}</Text>}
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
        <Text style={styles.footer}>Proyecto académico · En desarrollo</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
export default function App() { return <SafeAreaProvider><SessionScreen /></SafeAreaProvider>; }

const styles = StyleSheet.create({
  flex: { flex: 1 }, safe: { flex: 1, backgroundColor: '#f4f6f5' },
  page: { padding: 24, flexGrow: 1, gap: 14 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 24 },
  mark: { backgroundColor: '#163c39', width: 44, height: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  markText: { color: '#fff', fontSize: 28, fontWeight: '700' }, brandName: { color: '#223b3a', fontWeight: '700', fontSize: 24 },
  caption: { color: '#596d67', fontSize: 12 }, eyebrow: { fontSize: 11, letterSpacing: 1.8, color: '#466d62', fontWeight: '700' },
  heading: { fontSize: 30, fontWeight: '600', color: '#223b3a' }, copy: { color: '#596d67', fontSize: 15, lineHeight: 23 },
  card: { borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: '#dce5df', padding: 20, gap: 16 },
  name: { color: '#223b3a', fontSize: 23, fontWeight: '600' }, badge: { alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, backgroundColor: '#e7f1ec', borderRadius: 6 },
  badgeText: { color: '#19584d', fontWeight: '600' }, message: { color: '#43574d', backgroundColor: '#f3f5ed', padding: 12, borderRadius: 6, fontSize: 14, lineHeight: 21 },
  label: { fontSize: 14, fontWeight: '600', color: '#223b3a', marginBottom: -8 },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#8da49b', borderRadius: 6, padding: 12, color: '#223b3a', fontSize: 16 },
  button: { minHeight: 48, borderRadius: 8, padding: 13, backgroundColor: '#226d60', alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' }, secondary: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#226d60' },
  secondaryText: { color: '#226d60' }, disabled: { opacity: 0.5 }, pressed: { opacity: 0.8 },
  footer: { fontSize: 12, color: '#66796f', textAlign: 'center', marginTop: 'auto', paddingTop: 24 },
});
