import {Navigate} from 'react-router-dom';import {useAuth} from '../context/AuthContext';
export default function ProtectedRoute({children,role}){const {user}=useAuth();if(!user)return <Navigate to="/login" replace/>;if(role&&!(Array.isArray(role)?role:[role]).includes(user.role))return <Navigate to={user.role==='MANAGER'?'/':'/operator'} replace/>;return children;}
