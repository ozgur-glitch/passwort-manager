import 'react-native-get-random-values';
import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  FlatList,
  TextInput,
  Modal,
  SafeAreaView,
  StatusBar,
  ScrollView,
  Switch,
  Alert,
  Linking,
  Clipboard,
  Platform,
  BackHandler,
  Image,
  Dimensions,
  ActivityIndicator
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as FileSystem from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  encryptBackupPayload,
  decryptBackupPayload,
  encryptWithMasterKey,
  decryptWithMasterKey,
  createPinVerifier,
  verifyPinVerifier
} from './backupCrypto';

const HEADER_BANNER = require('./header.png');
const { width: SCREEN_WIDTH } = Dimensions.get('window');

const SECURE_MASTER_KEY_ALIAS = 'vault_master_key_v1';
const SECURE_PIN_ALIAS = 'vault_pin_verifier_v1';
const STORAGE_PASSWORDS_ENC_KEY = '@passwords_enc_v1';
const STORAGE_PASSWORDS_LEGACY_KEY = '@passwords_key';

const DEFAULT_PASSWORDS = [
  {
    id: '1',
    title: 'E-Mail Account',
    username: 'max.mustermann@example.com',
    password: 'Password123!',
    link: 'https://mail.example.com',
    lastChanged: '14.11.2026',
    isTrusted: false,
    subTasks: [{ id: 's1', name: 'Wiederherstellungs-PIN', note: '1234' }]
  },
  {
    id: '2',
    title: 'Bank-PIN',
    username: '123456',
    password: '1234',
    link: '',
    lastChanged: '01.01.2020',
    isTrusted: true,
    subTasks: []
  }
];

const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 30));

export default function App() {
  const [isLocked, setIsLocked] = useState(true);
  const [autoLockMinutes, setAutoLockMinutes] = useState('5');
  const inactivityTimerRef = useRef(null);

  const [masterKeyHex, setMasterKeyHex] = useState(null);
  const [hasPinConfigured, setHasPinConfigured] = useState(false);
  const [vaultDecryptError, setVaultDecryptError] = useState(false);

  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pinModalMode, setPinModalMode] = useState('verify'); // 'setup' | 'verify'
  const [pinInput, setPinInput] = useState('');
  const [pinConfirmInput, setPinConfirmInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [isPinProcessing, setIsPinProcessing] = useState(false);
  const pinResolverRef = useRef(null);

  const [isDarkMode, setIsDarkMode] = useState(false);
  const [passwords, setPasswords] = useState([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeAuditFilter, setActiveAuditFilter] = useState(null);
  const [expandedIds, setExpandedIds] = useState({});

  const [genLength, setGenLength] = useState('14');
  const [useSymbols, setUseSymbols] = useState(true);
  const [useNumbers, setUseNumbers] = useState(true);
  const [useUppercase, setUseUppercase] = useState(true);

  const [settingsTab, setSettingsTab] = useState('security');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [showPasswordId, setShowPasswordId] = useState(null);

  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [backupPassword, setBackupPassword] = useState('');
  const [backupPasswordConfirm, setBackupPasswordConfirm] = useState('');
  const [backupActionType, setBackupActionType] = useState(null);
  const [pendingImportUri, setPendingImportUri] = useState(null);
  const [isBackupProcessing, setIsBackupProcessing] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [title, setTitle] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [link, setLink] = useState('');
  const [lastChangedInput, setLastChangedInput] = useState('');
  const [subTasks, setSubTasks] = useState([]);
  const [isTrusted, setIsTrusted] = useState(false);

  const usernameRef = useRef(null);
  const linkRef = useRef(null);
  const dateRef = useRef(null);
  const passwordRef = useRef(null);

  const theme = isDarkMode ? darkTheme : lightTheme;

  const getOrCreateMasterKey = async () => {
    const existing = await SecureStore.getItemAsync(SECURE_MASTER_KEY_ALIAS);
    if (existing && /^[0-9a-fA-F]{64}$/.test(existing)) {
      return existing.toLowerCase();
    }
    const randomBytes = await Crypto.getRandomBytesAsync(32);
    const hex = Array.from(randomBytes)
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    await SecureStore.setItemAsync(SECURE_MASTER_KEY_ALIAS, hex, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
    });
    return hex;
  };

  const requestPinAuth = (mode = 'verify') => {
    return new Promise((resolve) => {
      pinResolverRef.current = resolve;
      setPinModalMode(mode);
      setPinInput('');
      setPinConfirmInput('');
      setPinError('');
      setIsPinProcessing(false);
      setPinModalVisible(true);
    });
  };

  const cancelPinAuth = () => {
    if (isPinProcessing) return;
    setPinModalVisible(false);
    setPinInput('');
    setPinConfirmInput('');
    setPinError('');
    const resolver = pinResolverRef.current;
    pinResolverRef.current = null;
    if (resolver) resolver(false);
  };

  const submitPinAuth = async () => {
    if (isPinProcessing) return;
    const cleanPin = pinInput.trim();
    if (cleanPin.length < 4) {
      setPinError('Bitte gib eine PIN mit mindestens 4 Zeichen ein.');
      return;
    }

    setIsPinProcessing(true);
    try {
      await yieldToUi();

      if (pinModalMode === 'setup') {
        if (cleanPin !== pinConfirmInput.trim()) {
          setPinError('Die PINs stimmen nicht überein.');
          return;
        }
        const verifier = await createPinVerifier(cleanPin);
        await SecureStore.setItemAsync(SECURE_PIN_ALIAS, verifier, {
          keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
        });
        setHasPinConfigured(true);
        setPinModalVisible(false);
        setPinInput('');
        setPinConfirmInput('');
        setPinError('');
        const resolver = pinResolverRef.current;
        pinResolverRef.current = null;
        if (resolver) resolver(true);
        return;
      }

      const storedVerifier = await SecureStore.getItemAsync(SECURE_PIN_ALIAS);
      if (!storedVerifier) {
        setPinModalMode('setup');
        setPinError('Noch keine App-PIN eingerichtet. Bitte lege jetzt eine fest.');
        return;
      }

      const valid = verifyPinVerifier(cleanPin, storedVerifier);
      if (!valid) {
        setPinError('Falsche App-PIN.');
        return;
      }

      setPinModalVisible(false);
      setPinInput('');
      setPinConfirmInput('');
      setPinError('');
      const resolver = pinResolverRef.current;
      pinResolverRef.current = null;
      if (resolver) resolver(true);
    } catch (e) {
      setPinError('PIN-Prüfung fehlgeschlagen.');
    } finally {
      setIsPinProcessing(false);
    }
  };

  const authenticateWithBiometrics = async (promptMessage = 'Identität bestätigen') => {
    try {
      const storedVerifier = await SecureStore.getItemAsync(SECURE_PIN_ALIAS);
      const pinExists = !!storedVerifier;
      setHasPinConfigured(pinExists);

      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();

      if (hasHardware && isEnrolled) {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage,
          fallbackLabel: pinExists ? 'App-PIN verwenden' : 'Abbrechen',
          disableDeviceFallback: false,
        });
        if (result.success) return true;
        if (!pinExists) return false;
        return await requestPinAuth('verify');
      }

      return await requestPinAuth(pinExists ? 'verify' : 'setup');
    } catch (error) {
      return false;
    }
  };

  const resetCorruptedVault = async () => {
    Alert.alert(
      'Lokalen Tresor zurücksetzen?',
      'Die verschlüsselten Tresor-Daten in diesem Gerät sind beschädigt und werden gelöscht. Danach kannst du ein gültiges .enc-Backup importieren.',
      [
        { text: 'Abbrechen', style: 'cancel' },
        {
          text: 'Zurücksetzen',
          style: 'destructive',
          onPress: async () => {
            try {
              await AsyncStorage.removeItem(STORAGE_PASSWORDS_ENC_KEY);
              await AsyncStorage.removeItem(STORAGE_PASSWORDS_LEGACY_KEY);
              await SecureStore.deleteItemAsync(SECURE_MASTER_KEY_ALIAS);
              const newKey = await getOrCreateMasterKey();
              setMasterKeyHex(newKey);
              setPasswords(DEFAULT_PASSWORDS);
              const encrypted = await encryptWithMasterKey(JSON.stringify(DEFAULT_PASSWORDS), newKey);
              await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
              setVaultDecryptError(false);
              Alert.alert('Erledigt', 'Tresor wurde neu initialisiert.');
            } catch (e) {
              Alert.alert('Fehler', 'Zurücksetzen fehlgeschlagen: ' + e.message);
            }
          }
        }
      ]
    );
  };

  const loadStoredData = async () => {
    try {
      setVaultDecryptError(false);
      const keyHex = await getOrCreateMasterKey();
      setMasterKeyHex(keyHex);

      const storedVerifier = await SecureStore.getItemAsync(SECURE_PIN_ALIAS);
      setHasPinConfigured(!!storedVerifier);

      const storedEncPasswords = await AsyncStorage.getItem(STORAGE_PASSWORDS_ENC_KEY);
      const storedLegacyPasswords = await AsyncStorage.getItem(STORAGE_PASSWORDS_LEGACY_KEY);
      const storedAutoLock = await AsyncStorage.getItem('@autolock_key');
      const storedDarkMode = await AsyncStorage.getItem('@darkmode_key');

      if (storedEncPasswords) {
        const decryptedJson = await decryptWithMasterKey(storedEncPasswords, keyHex);
        const parsed = JSON.parse(decryptedJson);
        if (!Array.isArray(parsed)) {
          throw new Error('Tresor-Payload ist kein Array.');
        }
        setPasswords(parsed);
      } else if (storedLegacyPasswords) {
        const legacyList = JSON.parse(storedLegacyPasswords);
        if (!Array.isArray(legacyList)) {
          throw new Error('Legacy-Tresor ist ungültig.');
        }
        setPasswords(legacyList);
        const encrypted = await encryptWithMasterKey(JSON.stringify(legacyList), keyHex);
        await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
        await AsyncStorage.removeItem(STORAGE_PASSWORDS_LEGACY_KEY);
      } else {
        setPasswords(DEFAULT_PASSWORDS);
        const encrypted = await encryptWithMasterKey(JSON.stringify(DEFAULT_PASSWORDS), keyHex);
        await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
      }

      if (storedAutoLock !== null && storedAutoLock !== undefined) {
        setAutoLockMinutes(storedAutoLock);
      } else {
        await AsyncStorage.setItem('@autolock_key', '5');
      }

      if (storedDarkMode !== null && storedDarkMode !== undefined) {
        setIsDarkMode(JSON.parse(storedDarkMode));
      }
    } catch (error) {
      console.error('Fehler beim Laden der Daten:', error);
      setVaultDecryptError(true);
      Alert.alert(
        'Fehler',
        'Tresor konnte nicht entschlüsselt werden. Du kannst ein Backup importieren oder den lokalen Tresor zurücksetzen.'
      );
    }
  };

  useEffect(() => {
    (async () => {
      const success = await authenticateWithBiometrics('Tresor entsperren');
      if (success) {
        await loadStoredData();
        setIsLocked(false);
      }
    })();
  }, []);

  const savePasswordsToStorage = async (newPasswords) => {
    try {
      const keyHex = masterKeyHex || (await getOrCreateMasterKey());
      if (!masterKeyHex) setMasterKeyHex(keyHex);
      const encrypted = await encryptWithMasterKey(JSON.stringify(newPasswords), keyHex);
      await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
      await AsyncStorage.removeItem(STORAGE_PASSWORDS_LEGACY_KEY);
      setPasswords(newPasswords);
      setVaultDecryptError(false);
      return true;
    } catch (error) {
      console.error('Fehler beim Speichern der Passwörter:', error);
      Alert.alert('Fehler', 'Verschlüsseltes Speichern fehlgeschlagen.');
      return false;
    }
  };

  const handleResetAppPin = async () => {
    const ok = await requestPinAuth('setup');
    if (ok) {
      Alert.alert('Erfolg', 'Neue App-PIN wurde gespeichert.');
    }
  };

  const handleAutoLockChange = async (value) => {
    setAutoLockMinutes(value);
    try {
      await AsyncStorage.setItem('@autolock_key', value);
    } catch (error) {
      console.error('Fehler beim Speichern des Auto-Lock:', error);
    }
  };

  useEffect(() => {
    AsyncStorage.setItem('@darkmode_key', JSON.stringify(isDarkMode));
  }, [isDarkMode]);

  useEffect(() => {
    const backAction = () => {
      if (pinModalVisible && !isPinProcessing) { cancelPinAuth(); return true; }
      if (isGuideOpen) { setIsGuideOpen(false); return true; }
      if (isSettingsOpen) { setIsSettingsOpen(false); return true; }
      if (isModalOpen) { setIsModalOpen(false); return true; }
      if (isBackupModalOpen && !isBackupProcessing) {
        closeBackupModal();
        return true;
      }
      return false;
    };
    const backHandler = BackHandler.addEventListener('hardwareBackPress', backAction);
    return () => backHandler.remove();
  }, [pinModalVisible, isPinProcessing, isGuideOpen, isSettingsOpen, isModalOpen, isBackupModalOpen, isBackupProcessing]);

  const toggleExpand = async (id) => {
    resetInactivityTimer();
    const isCurrentlyExpanded = !!expandedIds[id];

    if (!isCurrentlyExpanded) {
      const success = await authenticateWithBiometrics('Identität bestätigen, um Eintrag aufzuklappen');
      if (!success) {
        Alert.alert('Abgebrochen', 'Authentifizierung erforderlich.');
        return;
      }
    }

    setExpandedIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const resetInactivityTimer = () => {
    if (isLocked) return;
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    const mins = parseFloat(autoLockMinutes) || 5;
    inactivityTimerRef.current = setTimeout(() => setIsLocked(true), mins * 60 * 1000);
  };

  useEffect(() => {
    resetInactivityTimer();
    return () => { if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current); };
  }, [isLocked, autoLockMinutes]);

  const closeBackupModal = () => {
    if (isBackupProcessing) return;
    setBackupPassword('');
    setBackupPasswordConfirm('');
    setPendingImportUri(null);
    setBackupActionType(null);
    setIsBackupModalOpen(false);
  };

  const handleStartExport = () => {
    resetInactivityTimer();
    setBackupPassword('');
    setBackupPasswordConfirm('');
    setPendingImportUri(null);
    setBackupActionType('export');
    setIsBackupModalOpen(true);
  };

  const handleStartImport = async () => {
    resetInactivityTimer();
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', '*/*'],
        copyToCacheDirectory: true,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        setPendingImportUri(result.assets[0].uri);
        setBackupPassword('');
        setBackupPasswordConfirm('');
        setBackupActionType('import');
        setIsBackupModalOpen(true);
      }
    } catch (error) {
      Alert.alert('Fehler', 'Dateiauswahl fehlgeschlagen: ' + error.message);
    }
  };

  const executeEncryptedExport = async () => {
    if (isBackupProcessing) return;
    const pwd = backupPassword.trim();
    const pwdConfirm = backupPasswordConfirm.trim();

    if (!pwd) {
      Alert.alert('Fehler', 'Bitte gib ein Passwort für das Backup ein.');
      return;
    }
    if (pwd.length < 10) {
      Alert.alert('Hinweis', 'Bitte verwende für verschlüsselte Backups mindestens 10 Zeichen.');
      return;
    }
    if (pwd !== pwdConfirm) {
      Alert.alert('Fehler', 'Die Passwörter stimmen nicht überein. Bitte überprüfe deine Eingabe.');
      return;
    }

    setIsBackupProcessing(true);
    try {
      await yieldToUi();
      const rawData = JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        passwords,
        autoLockMinutes,
        isDarkMode
      });
      const encryptedContent = await encryptBackupPayload(rawData, pwd);

      const timestamp = new Date().toISOString().replace(/[:/]/g, '-').slice(0, 19);
      const fileName = `secure_backup_${timestamp}.enc`;

      if (Platform.OS === 'android') {
        const permissions = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
        if (permissions.granted) {
          const uri = await FileSystem.StorageAccessFramework.createFileAsync(
            permissions.directoryUri,
            fileName,
            'application/json'
          );
          await FileSystem.writeAsStringAsync(uri, encryptedContent, { encoding: FileSystem.EncodingType.UTF8 });
          closeBackupModal();
          Alert.alert('Erfolg', 'AES-256-GCM-Backup erfolgreich gespeichert.');
        }
      } else {
        const fileUri = `${FileSystem.documentDirectory}${fileName}`;
        await FileSystem.writeAsStringAsync(fileUri, encryptedContent, { encoding: FileSystem.EncodingType.UTF8 });
        closeBackupModal();
        Alert.alert('Erfolg', `AES-256-GCM-Backup erstellt unter:\n${fileUri}`);
      }
    } catch (error) {
      Alert.alert('Fehler', 'Export fehlgeschlagen: ' + error.message);
    } finally {
      setIsBackupProcessing(false);
    }
  };

  const executeEncryptedImport = async () => {
    if (isBackupProcessing) return;
    const pwd = backupPassword.trim();
    if (!pwd || !pendingImportUri) {
      Alert.alert('Fehler', 'Bitte gib das Passwort ein.');
      return;
    }

    setIsBackupProcessing(true);
    try {
      await yieldToUi();
      const fileContent = await FileSystem.readAsStringAsync(pendingImportUri, {
        encoding: FileSystem.EncodingType.UTF8,
      });

      if (!fileContent || fileContent.trim().length === 0) {
        Alert.alert('Fehler', 'Die ausgewählte Backup-Datei ist leer.');
        return;
      }

      let decryptedJson;
      try {
        decryptedJson = await decryptBackupPayload(fileContent.trim(), pwd);
      } catch (cryptoErr) {
        const msg = String(cryptoErr?.message || '');
        if (
          msg.toLowerCase().includes('format') ||
          msg.toLowerCase().includes('json') ||
          msg.toLowerCase().includes('version')
        ) {
          Alert.alert('Fehler', 'Backup-Format nicht kompatibel (z. B. altes Backup oder beschädigte Datei).');
        } else {
          Alert.alert('Fehler', 'Wiederherstellung fehlgeschlagen. Passwort oder Datei prüfen.');
        }
        return;
      }

      const parsedData = JSON.parse(decryptedJson);
      if (!parsedData || !Array.isArray(parsedData.passwords)) {
        Alert.alert('Fehler', 'Ungültiges Datenformat im Backup.');
        return;
      }

      const saved = await savePasswordsToStorage(parsedData.passwords);
      if (!saved) return;

      if (parsedData.autoLockMinutes !== undefined) {
        const nextAutoLock = String(parsedData.autoLockMinutes);
        setAutoLockMinutes(nextAutoLock);
        await AsyncStorage.setItem('@autolock_key', nextAutoLock);
      }
      if (typeof parsedData.isDarkMode === 'boolean') {
        setIsDarkMode(parsedData.isDarkMode);
      }

      closeBackupModal();
      Alert.alert('Erfolg', 'Backup erfolgreich entschlüsselt und wiederhergestellt!');
    } catch (error) {
      Alert.alert('Fehler', 'Wiederherstellung fehlgeschlagen. Passwort oder Datei prüfen.');
    } finally {
      setIsBackupProcessing(false);
    }
  };

  const isPasswordWeak = (item) => {
    if (item.isTrusted) return false;
    return item.password.length < 8;
  };

  const calculatePasswordStrength = (pwd) => {
    if (!pwd) return { score: 0, label: 'Leer', color: '#CBD5E1' };
    let score = 0;
    if (pwd.length >= 8) score += 30;
    if (pwd.length >= 12) score += 20;
    if (/[A-Z]/.test(pwd)) score += 15;
    if (/[0-9]/.test(pwd)) score += 15;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 20;
    if (score > 100) score = 100;

    let label = 'Schwach';
    let color = '#EF4444';
    if (score >= 40 && score < 70) { label = 'Mittel'; color = '#F59E0B'; }
    else if (score >= 70 && score < 100) { label = 'Stark'; color = '#3B82F6'; }
    else if (score === 100) { label = 'Sehr sicher'; color = '#10B981'; }

    return { score, label, color };
  };

  const isPasswordOlderThanOneYear = (item) => {
    if (item.isTrusted) return false;
    if (!item.lastChanged) return false;
    const parts = item.lastChanged.split('.');
    if (parts.length !== 3) return false;
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const year = parseInt(parts[2], 10);
    const lastDate = new Date(year, month, day);
    const diffTime = new Date() - lastDate;
    return diffTime / (1000 * 60 * 60 * 24) > 365;
  };

  const formatDateString = (input) => {
    const cleaned = input.replace(/\D/g, '');
    if (cleaned.length === 8) {
      return `${cleaned.substring(0, 2)}.${cleaned.substring(2, 4)}.${cleaned.substring(4, 8)}`;
    }
    const today = new Date();
    return `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${today.getFullYear()}`;
  };

  const handleOpenAddModal = () => {
    resetInactivityTimer();
    setEditingId(null);
    setTitle('');
    setUsername('');
    setPassword('');
    setLink('');
    setLastChangedInput('');
    setSubTasks([]);
    setIsTrusted(false);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (item) => {
    resetInactivityTimer();
    setEditingId(item.id);
    setTitle(item.title);
    setUsername(item.username);
    setPassword(item.password);
    setLink(item.link || '');
    setLastChangedInput(item.lastChanged ? item.lastChanged.replace(/\./g, '') : '');
    setSubTasks(item.subTasks ? [...item.subTasks] : []);
    setIsTrusted(!!item.isTrusted);
    setIsModalOpen(true);
  };

  const handleSavePassword = async () => {
    resetInactivityTimer();
    if (!title || !password) {
      Alert.alert('Fehler', 'Bitte gib mindestens einen Titel und ein Passwort ein.');
      return;
    }

    const formattedDate = formatDateString(lastChangedInput);
    let updatedList = [...passwords];

    if (editingId) {
      updatedList = updatedList.map(item =>
        item.id === editingId
          ? { ...item, title, username, password, link, lastChanged: formattedDate, subTasks, isTrusted }
          : item
      );
    } else {
      updatedList.push({
        id: Date.now().toString(),
        title,
        username,
        password,
        link,
        lastChanged: formattedDate,
        subTasks,
        isTrusted
      });
    }

    updatedList.sort((a, b) => a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }));

    const saved = await savePasswordsToStorage(updatedList);
    if (saved) setIsModalOpen(false);
  };

  const handleDeletePassword = async (id) => {
    const success = await authenticateWithBiometrics('Identität bestätigen, um Eintrag zu löschen');
    if (!success) {
      Alert.alert('Abgebrochen', 'Authentifizierung erforderlich.');
      return;
    }
    resetInactivityTimer();
    const updatedList = passwords.filter(item => item.id !== id);
    await savePasswordsToStorage(updatedList);
  };

  const generateRandomPassword = () => {
    resetInactivityTimer();
    let chars = 'abcdefghijklmnopqrstuvwxyz';
    if (useUppercase) chars += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (useNumbers) chars += '0123456789';
    if (useSymbols) chars += '!@#$%^&*()_+-=[]{}|;:,.<>?';

    const length = parseInt(genLength, 10) || 14;
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setPassword(result);
  };

  const copyToClipboard = (text, label) => {
    resetInactivityTimer();
    Clipboard.setString(text);
    Alert.alert('Kopiert!', `${label} wurde in die Zwischenablage kopiert.`);
  };

  const openLink = (url) => {
    resetInactivityTimer();
    if (!url) return;
    let formattedUrl = url;
    if (!url.startsWith('http://') && !url.startsWith('https://')) formattedUrl = 'https://' + url;
    Linking.openURL(formattedUrl).catch(() => Alert.alert('Fehler', 'Der Link konnte nicht geöffnet werden.'));
  };

  const addSubTaskField = () => {
    resetInactivityTimer();
    setSubTasks([...subTasks, { id: Date.now().toString(), name: '', note: '' }]);
  };

  const updateSubTask = (id, field, value) => {
    setSubTasks(subTasks.map(st => st.id === id ? { ...st, [field]: value } : st));
  };

  const removeSubTask = (id) => {
    setSubTasks(subTasks.filter(st => st.id !== id));
  };

  const getDuplicatePasswords = () => {
    const counts = {};
    passwords.forEach(p => {
      if (!p.isTrusted) {
        counts[p.password] = (counts[p.password] || 0) + 1;
      }
    });
    return Object.keys(counts).filter(pwd => counts[pwd] > 1);
  };

  const duplicateList = getDuplicatePasswords();
  const weakCount = passwords.filter(p => isPasswordWeak(p)).length;
  const oldPasswordCount = passwords.filter(p => isPasswordOlderThanOneYear(p)).length;

  const calculateSecurityHealthScore = () => {
    if (passwords.length === 0) return 100;

    let totalScore = 0;
    const maxScorePerItem = 100;

    passwords.forEach(item => {
      let itemScore = maxScorePerItem;

      if (!item.isTrusted) {
        if (isPasswordWeak(item)) itemScore -= 15;
        if (duplicateList.includes(item.password)) itemScore -= 10;
        if (isPasswordOlderThanOneYear(item)) itemScore -= 10;
      }

      if (itemScore < 0) itemScore = 0;
      totalScore += itemScore;
    });

    return Math.round(totalScore / passwords.length);
  };

  const healthScore = calculateSecurityHealthScore();
  const getHealthColor = (score) => {
    if (score >= 80) return '#10B981';
    if (score >= 50) return '#F59E0B';
    return '#EF4444';
  };

  const filteredPasswords = passwords.filter(item => {
    const matchesSearch =
      item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (item.username && item.username.toLowerCase().includes(searchQuery.toLowerCase()));

    if (!matchesSearch) return false;
    if (activeAuditFilter === 'WEAK') return isPasswordWeak(item);
    if (activeAuditFilter === 'DUPLICATES') return duplicateList.includes(item.password);
    if (activeAuditFilter === 'OLD') return isPasswordOlderThanOneYear(item);
    return true;
  });

  const jumpToFilter = (type) => {
    resetInactivityTimer();
    setActiveAuditFilter(type);
    setIsSettingsOpen(false);
  };

  const getFilterBannerText = () => {
    if (activeAuditFilter === 'WEAK') return 'Schwache Passwörter';
    if (activeAuditFilter === 'DUPLICATES') return 'Doppelte Passwörter';
    if (activeAuditFilter === 'OLD') return 'Älter als 1 Jahr';
    return '';
  };

  const strengthInfo = calculatePasswordStrength(password);

  const renderPinModal = () => (
    <Modal visible={pinModalVisible} animationType="fade" transparent={true}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalContent, { backgroundColor: theme.cardBg }]}>
          <Text style={[styles.modalTitle, { color: theme.text }]}>
            {pinModalMode === 'setup' ? 'App-PIN festlegen' : 'App-PIN eingeben'}
          </Text>
          <Text style={[styles.subtextCustom, { color: theme.subtext, marginBottom: 14, fontSize: 13 }]}>
            {pinModalMode === 'setup'
              ? 'Keine Biometrie verfügbar/aktiv. Lege eine App-PIN (mind. 4 Zeichen) als Fallback fest.'
              : 'Bestätige deinen Zugriff mit deiner App-PIN.'}
          </Text>

          <TextInput
            placeholder="App-PIN"
            placeholderTextColor={theme.subtext}
            secureTextEntry
            keyboardType="numeric"
            editable={!isPinProcessing}
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
            value={pinInput}
            onChangeText={(t) => { setPinInput(t); setPinError(''); }}
          />

          {pinModalMode === 'setup' && (
            <TextInput
              placeholder="App-PIN wiederholen"
              placeholderTextColor={theme.subtext}
              secureTextEntry
              keyboardType="numeric"
              editable={!isPinProcessing}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
              value={pinConfirmInput}
              onChangeText={(t) => { setPinConfirmInput(t); setPinError(''); }}
            />
          )}

          {isPinProcessing && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <ActivityIndicator size="small" color={theme.primary} />
              <Text style={{ color: theme.subtext, fontSize: 13 }}>
                {pinModalMode === 'setup' ? 'PIN wird gespeichert...' : 'PIN wird geprüft...'}
              </Text>
            </View>
          )}

          {pinError ? (
            <Text style={{ color: '#EF4444', fontSize: 12, fontWeight: 'bold', marginBottom: 10 }}>
              {pinError}
            </Text>
          ) : null}

          <View style={styles.modalActions}>
            <TouchableOpacity
              style={[styles.btn, { backgroundColor: theme.border, opacity: isPinProcessing ? 0.6 : 1 }]}
              onPress={cancelPinAuth}
              disabled={isPinProcessing}
            >
              <Text style={[styles.btnText, { color: theme.text }]}>Abbrechen</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, { backgroundColor: theme.primary, opacity: isPinProcessing ? 0.6 : 1 }]}
              onPress={submitPinAuth}
              disabled={isPinProcessing}
            >
              <Text style={[styles.btnText, { color: '#FFF' }]}>
                {pinModalMode === 'setup' ? 'PIN speichern' : 'Bestätigen'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );

  if (isLocked) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.bg, justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
        <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />
        <View style={[styles.lockCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
          <Text style={{ fontSize: 40, textAlign: 'center', marginBottom: 12 }}>🛡️</Text>
          <Text style={[styles.modalTitle, { textAlign: 'center', color: theme.text }]}>Tresor gesperrt</Text>
          <Text style={[styles.subtextCustom, { color: theme.subtext, textAlign: 'center', marginBottom: 24, lineHeight: 20 }]}>
            {hasPinConfigured
              ? 'Authentifiziere dich per Biometrie oder App-PIN, um den Tresor zu öffnen.'
              : 'Bitte authentifiziere dich oder richte zuerst eine App-PIN als Fallback ein.'}
          </Text>
          <TouchableOpacity
            style={[styles.btnFull, { backgroundColor: theme.primary }]}
            onPress={async () => {
              const succ = await authenticateWithBiometrics('Tresor entsperren');
              if (succ) {
                await loadStoredData();
                setIsLocked(false);
              }
            }}
          >
            <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 16 }}>Tresor entsperren</Text>
          </TouchableOpacity>
        </View>
        {renderPinModal()}
      </SafeAreaView>
    );
  }

  return (
    <View
      style={[styles.container, { backgroundColor: theme.bg }]}
      onTouchStart={resetInactivityTimer}
    >
      <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />

      <View style={styles.bannerWrapper}>
        <Image
          source={HEADER_BANNER}
          style={styles.bannerImage}
          resizeMode="contain"
        />
      </View>

      {vaultDecryptError && (
        <View style={{ marginHorizontal: 16, marginTop: 12, padding: 12, borderRadius: 12, backgroundColor: '#FEE2E2', borderWidth: 1, borderColor: '#EF4444' }}>
          <Text style={{ color: '#991B1B', fontWeight: 'bold', fontSize: 13 }}>
            Tresor konnte nicht entschlüsselt werden.
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
            <TouchableOpacity onPress={handleStartImport} style={{ backgroundColor: '#2563EB', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}>
              <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 12 }}>Backup importieren</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={resetCorruptedVault} style={{ backgroundColor: '#EF4444', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}>
              <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 12 }}>Tresor zurücksetzen</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <View style={[styles.searchFilterContainer, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
        <View style={styles.searchTopRow}>
          <View style={[styles.searchBarWrapper, { backgroundColor: theme.inputBg, borderColor: theme.border, flex: 1 }]}>
            <TextInput
              placeholder="🔍 Suchen..."
              placeholderTextColor={theme.subtext}
              style={[styles.searchInput, { color: theme.text }]}
              value={searchQuery}
              onChangeText={(text) => { resetInactivityTimer(); setSearchQuery(text); }}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')} style={styles.clearSearchBtn}>
                <Text style={{ color: theme.subtext, fontSize: 14, fontWeight: 'bold' }}>✕</Text>
              </TouchableOpacity>
            )}
          </View>

          <TouchableOpacity
            onPress={() => { resetInactivityTimer(); setIsSettingsOpen(true); }}
            style={[styles.settingsInlineBtn, { backgroundColor: theme.inputBg, borderColor: theme.border }]}
            accessibilityLabel="Einstellungen öffnen"
          >
            <Text style={{ fontSize: 19 }}>⚙️</Text>
          </TouchableOpacity>
        </View>

        {activeAuditFilter && (
          <View style={styles.filterBanner}>
            <Text style={styles.filterBannerText}>Filter: {getFilterBannerText()}</Text>
            <TouchableOpacity onPress={() => setActiveAuditFilter(null)}>
              <Text style={{ color: theme.primary, fontWeight: 'bold', fontSize: 12 }}>Filter zurücksetzen ✖</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      <View style={[styles.healthBanner, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
        <View style={styles.healthBannerLeft}>
          <Text style={{ fontSize: 24, marginRight: 10 }}>🛡️</Text>
          <View>
            <Text style={[styles.healthBannerTitle, { color: theme.text }]}>Tresor-Sicherheit</Text>
            <Text style={[styles.healthBannerSub, { color: theme.subtext }]}>
              {healthScore >= 80 ? 'Hervorragender Schutz' : healthScore >= 50 ? 'Verbesserungswürdig' : 'Kritische Risiken vorhanden'}
            </Text>
          </View>
        </View>
        <View style={[styles.healthScoreBadge, { backgroundColor: getHealthColor(healthScore) + '20', borderColor: getHealthColor(healthScore) }]}>
          <Text style={[styles.healthScoreText, { color: getHealthColor(healthScore) }]}>{healthScore}%</Text>
        </View>
      </View>

      <FlatList
        data={filteredPasswords}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: 16 }}
        renderItem={({ item }) => {
          const weak = !item.isTrusted && isPasswordWeak(item);
          const old = !item.isTrusted && isPasswordOlderThanOneYear(item);
          const isDuplicate = !item.isTrusted && duplicateList.includes(item.password);
          const isExpanded = !!expandedIds[item.id];
          const hasIssues = weak || old || isDuplicate;

          return (
            <TouchableOpacity
              activeOpacity={0.9}
              onPress={() => toggleExpand(item.id)}
              style={[styles.card, { backgroundColor: theme.cardBg, borderColor: theme.border }]}
            >
              <View style={[styles.cardAccentBar, { backgroundColor: item.isTrusted ? '#3B82F6' : (hasIssues ? '#EF4444' : theme.primary) }]} />

              <View style={styles.cardInner}>
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: 8 }}>
                    <Text style={[styles.cardTitle, { color: theme.text }]} numberOfLines={1}>{item.title}</Text>

                    <View style={styles.warningColumn}>
                      {item.isTrusted ? (
                        <View style={[styles.warningBadge, { backgroundColor: '#DBEAFE' }]}>
                          <Text style={[styles.warningBadgeText, { color: '#2563EB' }]}>Sicher</Text>
                        </View>
                      ) : (
                        <>
                          <View style={[styles.warningBadge, styles.badgeWeak, { opacity: weak ? 1 : 0 }]}>
                            <Text style={[styles.warningBadgeText, styles.badgeTextWeak]}>Schwach</Text>
                          </View>
                          <View style={[styles.warningBadge, styles.badgeDuplicate, { opacity: isDuplicate ? 1 : 0 }]}>
                            <Text style={[styles.warningBadgeText, styles.badgeTextDuplicate]}>Doppelt</Text>
                          </View>
                          <View style={[styles.warningBadge, styles.badgeOld, { opacity: old ? 1 : 0 }]}>
                            <Text style={[styles.warningBadgeText, styles.badgeTextOld]}>Veraltet</Text>
                          </View>
                        </>
                      )}
                    </View>
                  </View>

                  <View style={styles.cardActionsTop}>
                    <Text style={{ fontSize: 14, color: theme.subtext, marginLeft: 4 }}>{isExpanded ? '▲' : '▼'}</Text>
                  </View>
                </View>

                {isExpanded && (
                  <View style={{ marginTop: 8 }}>
                    {item.username ? (
                      <View style={styles.infoRow}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <Text style={[styles.infoLabel, { color: theme.subtext }]}>Benutzername</Text>
                          <Text style={[styles.infoValue, { color: theme.text }]} numberOfLines={1}>{item.username}</Text>
                        </View>
                        <TouchableOpacity style={[styles.miniBtn, { backgroundColor: theme.primaryLight }]} onPress={() => copyToClipboard(item.username, 'Benutzername')}>
                          <Text style={[styles.miniBtnText, { color: theme.primary }]}>Kopieren</Text>
                        </TouchableOpacity>
                      </View>
                    ) : null}

                    {item.link ? (
                      <View style={styles.infoRow}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <Text style={[styles.infoLabel, { color: theme.subtext }]}>Website</Text>
                          <TouchableOpacity onPress={() => openLink(item.link)}>
                            <Text style={[styles.infoValue, { color: theme.primary, textDecorationLine: 'underline' }]} numberOfLines={1}>
                              {item.link}
                            </Text>
                          </TouchableOpacity>
                        </View>
                        <TouchableOpacity style={[styles.miniBtn, { backgroundColor: theme.primaryLight }]} onPress={() => openLink(item.link)}>
                          <Text style={[styles.miniBtnText, { color: theme.primary }]}>Öffnen</Text>
                        </TouchableOpacity>
                      </View>
                    ) : null}

                    {item.lastChanged ? (
                      <View style={styles.infoRow}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <Text style={[styles.infoLabel, { color: theme.subtext }]}>Letzte Änderung</Text>
                          <Text style={[styles.infoValue, { color: old ? '#D97706' : theme.text }]} numberOfLines={1}>
                            {item.lastChanged} {old ? '⚠️ (älter als 1 Jahr)' : ''}
                          </Text>
                        </View>
                      </View>
                    ) : null}

                    <View style={styles.infoRow}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text style={[styles.infoLabel, { color: theme.subtext }]}>Passwort / PIN</Text>
                        <Text style={[styles.infoValue, { color: theme.text, fontWeight: 'bold' }]} numberOfLines={1}>
                          {showPasswordId === item.id ? item.password : '••••••••••••'}
                        </Text>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <TouchableOpacity
                          style={[styles.miniBtn, { backgroundColor: theme.primaryLight }]}
                          onPress={() => setShowPasswordId(showPasswordId === item.id ? null : item.id)}
                        >
                          <Text style={[styles.miniBtnText, { color: theme.primary }]}>
                            {showPasswordId === item.id ? 'Verbergen' : 'Anzeigen'}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.miniBtn, { backgroundColor: theme.primaryLight }]} onPress={() => copyToClipboard(item.password, 'Passwort')}>
                          <Text style={[styles.miniBtnText, { color: theme.primary }]}>Kopieren</Text>
                        </TouchableOpacity>
                      </View>
                    </View>

                    {item.subTasks && item.subTasks.length > 0 && (
                      <View style={{ marginTop: 8, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 6 }}>
                        <Text style={[styles.infoLabel, { color: theme.primary, marginBottom: 4 }]}>Unteraufgaben / Zusatzinfos:</Text>
                        {item.subTasks.map(st => (
                          <View key={st.id} style={[styles.subTaskDisplayCard, { backgroundColor: theme.inputBg, borderColor: theme.border }]}>
                            <Text style={{ fontSize: 13, fontWeight: 'bold', color: theme.text }}>{st.name || 'Unbenannt'}</Text>
                            {st.note ? <Text style={{ fontSize: 12, color: theme.subtext, marginTop: 2 }}>{st.note}</Text> : null}
                          </View>
                        ))}
                      </View>
                    )}

                    <View style={styles.expandedActionsRow}>
                      <TouchableOpacity
                        onPress={() => handleOpenEditModal(item)}
                        style={[styles.expandedActionBtn, { backgroundColor: theme.primaryLight }]}
                      >
                        <Text style={{ fontSize: 13, fontWeight: 'bold', color: theme.primary }}>✏️ Bearbeiten</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        onPress={() => handleDeletePassword(item.id)}
                        style={[styles.expandedActionBtn, { backgroundColor: theme.dangerBg }]}
                      >
                        <Text style={{ fontSize: 13, fontWeight: 'bold', color: '#EF4444' }}>🗑️ Löschen</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>
            </TouchableOpacity>
          );
        }}
        ListEmptyComponent={
          <Text style={[styles.emptyText, { color: theme.subtext }]}>Keine passenden Einträge gefunden.</Text>
        }
      />

      <TouchableOpacity
        style={[styles.fab, { backgroundColor: theme.primary }]}
        onPress={handleOpenAddModal}
      >
        <Text style={styles.fabText}>+</Text>
      </TouchableOpacity>

      {renderPinModal()}

      <Modal visible={isBackupModalOpen} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: theme.cardBg }]}>
            <Text style={[styles.modalTitle, { color: theme.text }]}>
              {backupActionType === 'export' ? 'Backup verschlüsseln (AES-256-GCM)' : 'Backup entschlüsseln (AES-256-GCM)'}
            </Text>
            <Text style={[styles.subtextCustom, { color: theme.subtext, marginBottom: 16, fontSize: 13 }]}>
              {backupActionType === 'export'
                ? 'Gib ein sicheres Passwort (mind. 10 Zeichen) ein und bestätige es, um das Backup mit PBKDF2 + AES-256-GCM zu schützen.'
                : 'Gib das Passwort ein, mit dem dieses Backup verschlüsselt wurde.'}
            </Text>

            <TextInput
              placeholder={backupActionType === 'export' ? 'Backup-Passwort vergeben' : 'Backup-Passwort'}
              placeholderTextColor={theme.subtext}
              secureTextEntry
              editable={!isBackupProcessing}
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
              value={backupPassword}
              onChangeText={setBackupPassword}
              autoCapitalize="none"
            />

            {backupActionType === 'export' && (
              <TextInput
                placeholder="Passwort wiederholen"
                placeholderTextColor={theme.subtext}
                secureTextEntry
                editable={!isBackupProcessing}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                value={backupPasswordConfirm}
                onChangeText={setBackupPasswordConfirm}
                autoCapitalize="none"
              />
            )}

            {isBackupProcessing && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <ActivityIndicator size="small" color={theme.primary} />
                <Text style={{ color: theme.subtext, fontSize: 13 }}>
                  {backupActionType === 'export' ? 'Schlüssel wird abgeleitet & verschlüsselt...' : 'Backup wird entschlüsselt & geprüft...'}
                </Text>
              </View>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: theme.border, opacity: isBackupProcessing ? 0.6 : 1 }]}
                onPress={closeBackupModal}
                disabled={isBackupProcessing}
              >
                <Text style={[styles.btnText, { color: theme.text }]}>Abbrechen</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, { backgroundColor: theme.primary, opacity: isBackupProcessing ? 0.6 : 1 }]}
                onPress={backupActionType === 'export' ? executeEncryptedExport : executeEncryptedImport}
                disabled={isBackupProcessing}
              >
                <Text style={[styles.btnText, { color: '#FFF' }]}>
                  {backupActionType === 'export' ? 'Exportieren' : 'Wiederherstellen'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={isModalOpen} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: theme.cardBg, maxHeight: '90%' }]}>
            <Text style={[styles.modalTitle, { color: theme.text }]}>
              {editingId ? 'Eintrag bearbeiten' : 'Neuer Eintrag'}
            </Text>

            <ScrollView showsVerticalScrollIndicator={false}>
              <TextInput
                placeholder="Titel (z. B. Bank-PIN) *"
                placeholderTextColor={theme.subtext}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                value={title}
                onChangeText={setTitle}
                returnKeyType="next"
                onSubmitEditing={() => usernameRef.current?.focus()}
                blurOnSubmit={false}
              />

              <TextInput
                ref={usernameRef}
                placeholder="Benutzername / E-Mail (optional)"
                placeholderTextColor={theme.subtext}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                value={username}
                onChangeText={setUsername}
                autoCapitalize="none"
                returnKeyType="next"
                onSubmitEditing={() => linkRef.current?.focus()}
                blurOnSubmit={false}
              />

              <TextInput
                ref={linkRef}
                placeholder="Web-Link (optional)"
                placeholderTextColor={theme.subtext}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                value={link}
                onChangeText={setLink}
                autoCapitalize="none"
                returnKeyType="next"
                onSubmitEditing={() => dateRef.current?.focus()}
                blurOnSubmit={false}
              />

              <TextInput
                ref={dateRef}
                placeholder="Letzte Änderung (TTMMJJJJ)"
                placeholderTextColor={theme.subtext}
                style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                value={lastChangedInput}
                onChangeText={setLastChangedInput}
                keyboardType="numeric"
                maxLength={8}
                returnKeyType="next"
                onSubmitEditing={() => passwordRef.current?.focus()}
                blurOnSubmit={false}
              />

              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                <TextInput
                  ref={passwordRef}
                  placeholder="Passwort oder PIN (z.B. 1234) *"
                  placeholderTextColor={theme.subtext}
                  style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg, flex: 1, marginBottom: 0 }]}
                  value={password}
                  onChangeText={setPassword}
                />
                <TouchableOpacity style={[styles.btnGen, { backgroundColor: theme.primary }]} onPress={generateRandomPassword}>
                  <Text style={{ color: '#fff', fontSize: 13, fontWeight: '600' }}>Generieren</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.strengthContainer}>
                <View style={styles.strengthHeaderRow}>
                  <Text style={[styles.strengthLabelTitle, { color: theme.subtext }]}>Sicherheit:</Text>
                  <Text style={[styles.strengthLabelText, { color: strengthInfo.color }]}>
                    {strengthInfo.label} ({strengthInfo.score}%)
                  </Text>
                </View>
                <View style={[styles.strengthBarBg, { backgroundColor: theme.border }]}>
                  <View style={[styles.strengthBarFill, { width: `${strengthInfo.score}%`, backgroundColor: strengthInfo.color }]} />
                </View>
              </View>

              <View style={[styles.settingRow, { borderBottomColor: theme.border, marginVertical: 8 }]}>
                <View style={{ flex: 1, marginRight: 10 }}>
                  <Text style={[styles.settingText, { color: theme.text, fontWeight: 'bold' }]}>Als sicher markieren (Ausnahme)</Text>
                  <Text style={{ fontSize: 11, color: theme.subtext, marginTop: 2 }}>Ignoriert Warnungen (z. B. für Bank-PINs)</Text>
                </View>
                <Switch value={isTrusted} onValueChange={setIsTrusted} trackColor={{ false: '#cbd5e1', true: '#3b82f6' }} />
              </View>

              <View style={{ marginTop: 12, marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <Text style={[styles.settingText, { color: theme.text, fontWeight: 'bold', fontSize: 14 }]}>Unteraufgaben / Zusatzfelder</Text>
                  <TouchableOpacity style={[styles.miniBtn, { backgroundColor: theme.primaryLight }]} onPress={addSubTaskField}>
                    <Text style={[styles.miniBtnText, { color: theme.primary }]}>+ Hinzufügen</Text>
                  </TouchableOpacity>
                </View>

                {subTasks.map((st) => (
                  <View key={st.id} style={[styles.subTaskContainer, { backgroundColor: theme.inputBg, borderColor: theme.border }]}>
                    <TextInput
                      placeholder="Name (z.B. PIN)"
                      placeholderTextColor={theme.subtext}
                      style={[styles.subTaskInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.cardBg }]}
                      value={st.name}
                      onChangeText={(val) => updateSubTask(st.id, 'name', val)}
                    />
                    <TextInput
                      placeholder="Notiz / Inhalt"
                      placeholderTextColor={theme.subtext}
                      style={[styles.subTaskInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.cardBg, marginTop: 6 }]}
                      value={st.note}
                      onChangeText={(val) => updateSubTask(st.id, 'note', val)}
                    />
                    <TouchableOpacity onPress={() => removeSubTask(st.id)} style={{ alignSelf: 'flex-end', marginTop: 4 }}>
                      <Text style={{ color: '#EF4444', fontSize: 12, fontWeight: 'bold' }}>Entfernen ✖</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>

              <View style={styles.modalActions}>
                <TouchableOpacity style={[styles.btn, { backgroundColor: theme.border }]} onPress={() => setIsModalOpen(false)}>
                  <Text style={[styles.btnText, { color: theme.text }]}>Abbrechen</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.btn, { backgroundColor: theme.primary }]} onPress={handleSavePassword}>
                  <Text style={[styles.btnText, { color: '#FFF' }]}>Speichern</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={isSettingsOpen} animationType="slide">
        <SafeAreaView style={[styles.container, { backgroundColor: theme.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0 }]}>
          <View style={[styles.header, { backgroundColor: theme.headerBg }]}>
            <View style={styles.headerLeft}>
              <Text style={styles.headerTitle}>Einstellungen</Text>
            </View>
            <TouchableOpacity onPress={() => setIsSettingsOpen(false)} style={styles.iconButton}>
              <Text style={{ fontSize: 16, color: '#FFF', fontWeight: 'bold' }}>Fertig</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.tabBar, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
            <TouchableOpacity style={[styles.tabItem, settingsTab === 'security' && { borderBottomColor: theme.primary, borderBottomWidth: 3 }]} onPress={() => setSettingsTab('security')}>
              <Text style={[styles.tabText, { color: settingsTab === 'security' ? theme.primary : theme.subtext }]}>Sicherheit & Audit</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.tabItem, settingsTab === 'generator' && { borderBottomColor: theme.primary, borderBottomWidth: 3 }]} onPress={() => setSettingsTab('generator')}>
              <Text style={[styles.tabText, { color: settingsTab === 'generator' ? theme.primary : theme.subtext }]}>Generator</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.tabItem, settingsTab === 'general' && { borderBottomColor: theme.primary, borderBottomWidth: 3 }]} onPress={() => setSettingsTab('general')}>
              <Text style={[styles.tabText, { color: settingsTab === 'general' ? theme.primary : theme.subtext }]}>Allgemein</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={{ padding: 16 }}>
            {settingsTab === 'security' && (
              <View>
                <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
                  <View style={{ flex: 1, marginRight: 10 }}>
                    <Text style={[styles.settingText, { color: theme.text }]}>Auto-Lock (Minuten)</Text>
                    <Text style={{ fontSize: 11, color: theme.subtext, marginTop: 2 }}>Sperrt die App nach Inaktivität</Text>
                  </View>
                  <TextInput
                    style={[styles.numberInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                    value={autoLockMinutes}
                    onChangeText={handleAutoLockChange}
                    keyboardType="numeric"
                    maxLength={3}
                  />
                </View>

                <TouchableOpacity style={[styles.settingRow, { borderBottomColor: theme.border }]} onPress={handleResetAppPin}>
                  <View style={{ flex: 1, marginRight: 10 }}>
                    <Text style={[styles.settingText, { color: theme.text }]}>
                      {hasPinConfigured ? 'App-PIN ändern' : 'App-PIN festlegen'}
                    </Text>
                    <Text style={{ fontSize: 11, color: theme.subtext, marginTop: 2 }}>Fallback, wenn keine Biometrie verfügbar ist</Text>
                  </View>
                  <Text style={{ color: theme.subtext }}>›</Text>
                </TouchableOpacity>

                <Text style={[styles.sectionHeader, { color: theme.primary }]}>💾 Verschlüsselte Backups</Text>
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 6, marginBottom: 16 }}>
                  <TouchableOpacity style={[styles.backupBtn, { backgroundColor: theme.primary, flex: 1 }]} onPress={handleStartExport}>
                    <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 14 }}>Backup exportieren</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.backupBtn, { backgroundColor: theme.cardBg, borderColor: theme.border, borderWidth: 1, flex: 1 }]} onPress={handleStartImport}>
                    <Text style={{ color: theme.text, fontWeight: 'bold', fontSize: 14 }}>Backup importieren</Text>
                  </TouchableOpacity>
                </View>

                <Text style={[styles.sectionHeader, { color: theme.primary }]}>🛡️ Passwort-Sicherheits-Check</Text>
                <View style={[styles.auditContainer, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
                  <View style={styles.auditItem}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.auditTitle, { color: theme.text }]}>Gesamteinträge</Text>
                      <Text style={[styles.auditSub, { color: theme.subtext }]}>Gespeicherte Tresor-Einträge</Text>
                    </View>
                    <View style={styles.auditRightWrapper}>
                      <View style={[styles.auditBadge, { backgroundColor: theme.inputBg }]}>
                        <Text style={[styles.auditBadgeText, { color: theme.text }]}>{passwords.length}</Text>
                      </View>
                      <View style={styles.arrowPlaceholder} />
                    </View>
                  </View>

                  <TouchableOpacity style={[styles.auditItem, { borderTopWidth: 1, borderTopColor: theme.border }]} onPress={() => jumpToFilter('WEAK')} disabled={weakCount === 0}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.auditTitle, { color: theme.text }]}>Schwache Passwörter</Text>
                      <Text style={[styles.auditSub, { color: theme.subtext }]}>Weniger als 8 Zeichen</Text>
                    </View>
                    <View style={styles.auditRightWrapper}>
                      <View style={[styles.auditBadge, { backgroundColor: weakCount > 0 ? '#FEE2E2' : '#D1FAE5' }]}>
                        <Text style={[styles.auditBadgeText, { color: weakCount > 0 ? '#EF4444' : '#10B981' }]}>{weakCount} {weakCount > 0 ? '⚠️' : '✅'}</Text>
                      </View>
                      {weakCount > 0 ? <Text style={[styles.arrowText, { color: theme.primary }]}>›</Text> : <View style={styles.arrowPlaceholder} />}
                    </View>
                  </TouchableOpacity>

                  <TouchableOpacity style={[styles.auditItem, { borderTopWidth: 1, borderTopColor: theme.border }]} onPress={() => jumpToFilter('DUPLICATES')} disabled={duplicateList.length === 0}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.auditTitle, { color: theme.text }]}>Doppelte Passwörter</Text>
                      <Text style={[styles.auditSub, { color: theme.subtext }]}>Mehrfach verwendete Codes</Text>
                    </View>
                    <View style={styles.auditRightWrapper}>
                      <View style={[styles.auditBadge, { backgroundColor: duplicateList.length > 0 ? '#FFEDD5' : '#D1FAE5' }]}>
                        <Text style={[styles.auditBadgeText, { color: duplicateList.length > 0 ? '#F97316' : '#10B981' }]}>{duplicateList.length} {duplicateList.length > 0 ? '⚠️' : '✅'}</Text>
                      </View>
                      {duplicateList.length > 0 ? <Text style={[styles.arrowText, { color: theme.primary }]}>›</Text> : <View style={styles.arrowPlaceholder} />}
                    </View>
                  </TouchableOpacity>

                  <TouchableOpacity style={[styles.auditItem, { borderTopWidth: 1, borderTopColor: theme.border }]} onPress={() => jumpToFilter('OLD')} disabled={oldPasswordCount === 0}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.auditTitle, { color: theme.text }]}>Älter als 1 Jahr</Text>
                      <Text style={[styles.auditSub, { color: theme.subtext }]}>Lange nicht geändert</Text>
                    </View>
                    <View style={styles.auditRightWrapper}>
                      <View style={[styles.auditBadge, { backgroundColor: oldPasswordCount > 0 ? '#FEF3C7' : '#D1FAE5' }]}>
                        <Text style={[styles.auditBadgeText, { color: oldPasswordCount > 0 ? '#D97706' : '#10B981' }]}>{oldPasswordCount} {oldPasswordCount > 0 ? '⚠️' : '✅'}</Text>
                      </View>
                      {oldPasswordCount > 0 ? <Text style={[styles.arrowText, { color: theme.primary }]}>›</Text> : <View style={styles.arrowPlaceholder} />}
                    </View>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {settingsTab === 'generator' && (
              <View>
                <Text style={[styles.sectionHeader, { color: theme.primary, marginTop: 0 }]}>🔑 Passwort-Generator Optionen</Text>
                <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
                  <Text style={[styles.settingText, { color: theme.text }]}>Zeichenlänge</Text>
                  <TextInput
                    style={[styles.numberInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
                    value={genLength}
                    onChangeText={setGenLength}
                    keyboardType="numeric"
                    maxLength={2}
                  />
                </View>
                <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
                  <Text style={[styles.settingText, { color: theme.text }]}>Sonderzeichen einschließen (!@#...)</Text>
                  <Switch value={useSymbols} onValueChange={setUseSymbols} trackColor={{ false: '#cbd5e1', true: '#3b82f6' }} />
                </View>
                <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
                  <Text style={[styles.settingText, { color: theme.text }]}>Zahlen einschließen (0-9)</Text>
                  <Switch value={useNumbers} onValueChange={setUseNumbers} trackColor={{ false: '#cbd5e1', true: '#3b82f6' }} />
                </View>
                <View style={[styles.settingRow, { borderBottomColor: theme.border }]}>
                  <Text style={[styles.settingText, { color: theme.text }]}>Großbuchstaben (A-Z)</Text>
                  <Switch value={useUppercase} onValueChange={setUseUppercase} trackColor={{ false: '#cbd5e1', true: '#3b82f6' }} />
                </View>
              </View>
            )}

            {settingsTab === 'general' && (
              <View>
                <View style={[styles.settingRow, { borderBottomColor: theme.border, marginTop: 0 }]}>
                  <Text style={[styles.settingText, { color: theme.text }]}>Dunkelmodus</Text>
                  <Switch value={isDarkMode} onValueChange={setIsDarkMode} trackColor={{ false: '#cbd5e1', true: '#3b82f6' }} />
                </View>

                <TouchableOpacity style={[styles.settingRow, { borderBottomColor: theme.border }]} onPress={() => setIsGuideOpen(true)}>
                  <Text style={[styles.settingText, { color: theme.text }]}>📖 Benutzerhandbuch</Text>
                  <Text style={{ color: theme.subtext }}>›</Text>
                </TouchableOpacity>

                <View style={[styles.devSection, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
                  <Text style={[styles.devTitle, { color: theme.text }]}>Entwicklerinformationen</Text>
                  <Text style={[styles.devText, { color: theme.subtext }]}>Entwickler: Özgür Cetin</Text>
                  <Text style={[styles.devText, { color: theme.subtext }]}>E-Mail: ozgur.cetin@web.de</Text>
                  <Text style={[styles.devText, { color: theme.subtext }]}>Version: 5.0.0 (SecureStore + AES-256-GCM Tresor & PIN-Fallback)</Text>
                </View>
              </View>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal visible={isGuideOpen} animationType="fade">
        <SafeAreaView style={[styles.container, { backgroundColor: theme.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0 }]}>
          <View style={[styles.header, { backgroundColor: theme.headerBg }]}>
            <View style={styles.headerLeft}>
              <Text style={styles.headerTitle}>Benutzerhandbuch</Text>
            </View>
            <TouchableOpacity onPress={() => setIsGuideOpen(false)} style={styles.iconButton}>
              <Text style={{ fontSize: 16, color: '#FFF', fontWeight: 'bold' }}>Schließen</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={{ padding: 16 }}>
            <Text style={[styles.guideHeading, { color: theme.primary }]}>1. Die Hauptansicht & Tresor-Sicherheit</Text>
            <Text style={[styles.guideText, { color: theme.subtext }]}>
              • Tresor-Sicherheit (Health Score): Zeigt den Sicherheitszustand deiner Einträge.{'\n'}
              • Biometrie & App-PIN: Ohne Biometrie öffnet sich der Tresor nicht still, sondern verlangt eine App-PIN (beim ersten Start festlegbar).{'\n'}
              • Lokale Verschlüsselung: Der Master-Key liegt im SecureStore, die Tresor-Einträge werden mit AES-256-GCM verschlüsselt gespeichert.
            </Text>
            <View style={{ height: 30 }} />
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const lightTheme = {
  bg: '#F1F5F9', headerBg: '#061A3A', cardBg: '#FFFFFF', inputBg: '#F8FAFC',
  text: '#1E293B', subtext: '#64748B', border: '#E2E8F0', primary: '#2563EB',
  primaryLight: '#DBEAFE', actionBg: '#F1F5F9', dangerBg: '#FEE2E2'
};

const darkTheme = {
  bg: '#090D16', headerBg: '#061A3A', cardBg: '#111827', inputBg: '#1F2937',
  text: '#F3F4F6', subtext: '#9CA3AF', border: '#1F2937', primary: '#3B82F6',
  primaryLight: '#1E3A8A', actionBg: '#1F2937', dangerBg: '#450A0A'
};

const STATUSBAR_HEIGHT = Platform.OS === 'android' ? (StatusBar.currentHeight || 28) : 44;
const BANNER_HEIGHT = Math.round(SCREEN_WIDTH * 0.44);

const styles = StyleSheet.create({
  container: { flex: 1 },
  lockCard: {
    width: '88%', maxWidth: 380, borderRadius: 20, borderWidth: 1, padding: 24, elevation: 6,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 8
  },
  bannerWrapper: {
    width: '100%',
    height: BANNER_HEIGHT,
    paddingTop: STATUSBAR_HEIGHT,
    backgroundColor: '#041024',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
  },
  bannerImage: {
    width: '100%',
    height: '100%',
  },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 16,
    elevation: 4, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center' },
  headerTitle: { fontSize: 18, fontWeight: 'bold', color: '#FFFFFF', letterSpacing: 0.5 },
  iconButton: { padding: 6 },
  tabBar: { flexDirection: 'row', borderBottomWidth: 1, elevation: 2 },
  tabItem: { flex: 1, paddingVertical: 12, alignItems: 'center' },
  tabText: { fontSize: 13, fontWeight: 'bold' },
  searchFilterContainer: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1 },
  searchTopRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  searchBarWrapper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12 },
  searchInput: { flex: 1, paddingVertical: 10, fontSize: 14 },
  clearSearchBtn: { padding: 6 },
  settingsInlineBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterBanner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, paddingHorizontal: 4 },
  filterBannerText: { fontSize: 12, fontWeight: 'bold', color: '#EF4444' },
  healthBanner: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginHorizontal: 16, marginTop: 12, padding: 14, borderRadius: 14, borderWidth: 1,
    elevation: 2, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 2
  },
  healthBannerLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  healthBannerTitle: { fontSize: 15, fontWeight: 'bold' },
  healthBannerSub: { fontSize: 12, marginTop: 2 },
  healthScoreBadge: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  healthScoreText: { fontSize: 16, fontWeight: 'bold' },
  card: {
    borderRadius: 14, borderWidth: 1, marginBottom: 14, overflow: 'hidden', flexDirection: 'row',
    elevation: 3, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 4
  },
  cardAccentBar: { width: 6 },
  cardInner: { flex: 1, paddingHorizontal: 16, paddingVertical: 14 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', height: 32 },
  cardTitle: { fontSize: 16, fontWeight: 'bold', flex: 1 },
  warningColumn: { flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', gap: 4, marginLeft: 8, height: 32 },
  warningBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, minWidth: 72, alignItems: 'center', justifyContent: 'center' },
  warningBadgeText: { fontSize: 10, fontWeight: 'bold', textAlign: 'center' },
  badgeWeak: { backgroundColor: '#FEE2E2' },
  badgeTextWeak: { color: '#EF4444' },
  badgeDuplicate: { backgroundColor: '#FFEDD5' },
  badgeTextDuplicate: { color: '#F97316' },
  badgeOld: { backgroundColor: '#FEF3C7' },
  badgeTextOld: { color: '#D97706' },
  cardActionsTop: { flexDirection: 'row', gap: 6, alignItems: 'center', height: 32 },
  infoRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: 'rgba(0,0,0,0.03)', marginTop: 6
  },
  infoLabel: { fontSize: 10, textTransform: 'uppercase', fontWeight: '700', letterSpacing: 0.5, marginBottom: 2 },
  infoValue: { fontSize: 13 },
  miniBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  miniBtnText: { fontSize: 11, fontWeight: '700' },
  emptyText: { textAlign: 'center', marginTop: 40, fontSize: 14 },
  fab: {
    position: 'absolute', right: 20, bottom: 20, width: 58, height: 58, borderRadius: 29,
    justifyContent: 'center', alignItems: 'center', elevation: 6, shadowColor: '#2563EB',
    shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.4, shadowRadius: 6
  },
  fabText: { color: '#FFF', fontSize: 30, lineHeight: 32 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 20 },
  modalContent: {
    borderRadius: 18, padding: 20, shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.25, shadowRadius: 10, elevation: 8
  },
  modalTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 8 },
  input: { borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 12, fontSize: 14 },
  numberInput: { borderWidth: 1, borderRadius: 8, padding: 6, width: 60, textAlign: 'center', fontSize: 14 },
  btnGen: { paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  btnFull: { paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginTop: 4 },
  backupBtn: { paddingVertical: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  strengthContainer: { marginBottom: 16 },
  strengthHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  strengthLabelTitle: { fontSize: 12, fontWeight: '600' },
  strengthLabelText: { fontSize: 12, fontWeight: 'bold' },
  strengthBarBg: { height: 6, borderRadius: 3, overflow: 'hidden' },
  strengthBarFill: { height: '100%', borderRadius: 3 },
  subTaskContainer: { borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 8 },
  subTaskInput: { borderWidth: 1, borderRadius: 8, padding: 8, fontSize: 13 },
  subTaskDisplayCard: { borderWidth: 1, borderRadius: 8, padding: 8, marginBottom: 4 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 8 },
  btn: { paddingHorizontal: 18, paddingVertical: 12, borderRadius: 10 },
  btnText: { fontWeight: 'bold', fontSize: 14 },
  settingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1 },
  settingText: { fontSize: 15 },
  sectionHeader: { fontSize: 15, fontWeight: 'bold', marginTop: 22, marginBottom: 6 },
  auditContainer: { borderWidth: 1, borderRadius: 12, overflow: 'hidden', marginTop: 4 },
  auditItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 14 },
  auditTitle: { fontSize: 14, fontWeight: '600' },
  auditSub: { fontSize: 12, marginTop: 2 },
  auditRightWrapper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  auditBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, minWidth: 65, alignItems: 'center' },
  auditBadgeText: { fontSize: 13, fontWeight: 'bold' },
  arrowText: { fontSize: 13, fontWeight: 'bold', width: 12, textAlign: 'center' },
  arrowPlaceholder: { width: 12 },
  devSection: { marginTop: 28, padding: 16, borderRadius: 12, borderWidth: 1 },
  devTitle: { fontSize: 15, fontWeight: 'bold', marginBottom: 6 },
  devText: { fontSize: 13, marginBottom: 3 },
  guideHeading: { fontSize: 15, fontWeight: 'bold', marginTop: 16, marginBottom: 4 },
  guideText: { fontSize: 14, lineHeight: 20 },
  expandedActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(0,0,0,0.05)',
    paddingTop: 10
  },
  expandedActionBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
